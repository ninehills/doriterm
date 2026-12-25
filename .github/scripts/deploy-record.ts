#!/usr/bin/env bun
/**
 * The deployment GitHub shows for Deploy web's staging and production jobs. The jobs ask for no deployment of their own
 * (environment.deployment: false): GitHub creates that one while the job waits for its lock and marks it "error" when
 * a newer commit replaces the waiting job, though nothing failed (#4019). Instead `bun deploy-record.ts start <env>`
 * records a deployment only once the job has decided to deploy, and `bun deploy-record.ts finish` ends it with the
 * job's outcome, so only a deploy that ran and failed reads as failed.
 *
 * Env: HEAD_SHA (start), DEPLOYMENT_ID, JOB_STATUS and ENVIRONMENT_URL (finish), GITHUB_REPOSITORY, GITHUB_TOKEN,
 * GITHUB_SERVER_URL, GITHUB_RUN_ID and GITHUB_OUTPUT.
 */
import { appendFileSync } from "node:fs";

type State = "success" | "failure" | "inactive";

/** A job's status (job.status) as the deployment state: a deploy cancelled while it ran failed nothing. */
export function finalState(jobStatus: string): State {
  if (jobStatus === "success") return "success";
  if (jobStatus === "cancelled") return "inactive";
  return "failure";
}

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function post(path: string, body: Record<string, unknown>): Promise<{ id: number }> {
  const response = await fetch(`https://api.github.com/repos/${need("GITHUB_REPOSITORY")}/deployments${path}`, {
    method: "POST",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${need("GITHUB_TOKEN")}`,
      "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`POST deployments${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as { id: number };
}

if (import.meta.main) {
  const [command, environment] = Bun.argv.slice(2);
  const logUrl = `${need("GITHUB_SERVER_URL")}/${need("GITHUB_REPOSITORY")}/actions/runs/${need("GITHUB_RUN_ID")}`;
  if (command === "start" && environment) {
    const { id } = await post("", {
      ref: need("HEAD_SHA"),
      environment,
      auto_merge: false,
      required_contexts: [],
      production_environment: environment === "production",
    });
    await post(`/${id}/statuses`, { state: "in_progress", log_url: logUrl });
    appendFileSync(need("GITHUB_OUTPUT"), `id=${id}\n`);
  } else if (command === "finish") {
    await post(`/${need("DEPLOYMENT_ID")}/statuses`, {
      state: finalState(need("JOB_STATUS")),
      log_url: logUrl,
      environment_url: need("ENVIRONMENT_URL"),
    });
  } else {
    throw new Error("usage: deploy-record.ts start <environment> | finish");
  }
}
