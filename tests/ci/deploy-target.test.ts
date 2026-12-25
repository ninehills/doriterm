import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Target, targetProblems } from "../../.github/scripts/deploy-target.ts";

const ROOT = join(import.meta.dir, "..", "..");
const WEB = join(ROOT, "apps", "web", "wrangler.jsonc");
const STAGING: Target = {
  env: "staging",
  worker: "doriface-web-staging",
  hosts: ["staging.dori.ninehills.tech"],
  productionWorker: "doriface-web",
};
const PRODUCTION: Target = {
  env: "",
  worker: "doriface-web",
  hosts: ["dori.ninehills.tech"],
  productionWorker: undefined,
};

const web = (): Record<string, unknown> => Bun.JSONC.parse(readFileSync(WEB, "utf8")) as Record<string, unknown>;

/**
 * apps/web/wrangler.jsonc with its staging section, and the production top level, changed as a pull request could
 * change them.
 */
const edited = (
  edit: (staging: Record<string, unknown>, production: Record<string, unknown>) => void,
): Record<string, unknown> => {
  const config = web() as { env: { staging: Record<string, unknown> } };
  edit(config.env.staging, config);
  return config;
};

test("the web app's own configuration deploys staging and production to exactly their hosts", () => {
  expect(targetProblems(web(), STAGING)).toEqual([]);
  expect(targetProblems(web(), PRODUCTION)).toEqual([]);
});

// #816: a staging job runs the pull request's own wrangler.jsonc with the deploy token.
test("a staging section that would reach a production host or worker is refused", () => {
  const configs = [
    edited((staging) => {
      staging["routes"] = [{ pattern: "dori.ninehills.tech", custom_domain: true }];
    }),
    edited((staging) => {
      staging["name"] = "doriface-web";
    }),
    edited((staging) => {
      staging["routes"] = [
        ...(staging["routes"] as unknown[]),
        { pattern: "dori.ninehills.tech/*", zone_name: "ninehills.tech" },
      ];
    }),
    edited((staging) => {
      staging["workers_dev"] = true;
    }),
    edited((staging) => {
      staging["route"] = "dori.ninehills.tech/*";
    }),
  ];
  for (const config of configs) expect(targetProblems(config, STAGING)).not.toEqual([]);
});

// #1218: what the routes cannot show is that a binding still reaches the production worker or its resources.
test("a staging section whose bindings reach production is refused", () => {
  const shared = (key: string, binding: unknown) =>
    edited((staging, production) => {
      production[key] = [binding];
      staging[key] = [binding];
    });
  const configs = [
    edited((staging) => {
      staging["services"] = [{ binding: "WEB", service: "doriface-web" }];
    }),
    edited((staging) => {
      staging["durable_objects"] = { bindings: [{ name: "ROOM", class_name: "Room", script_name: "doriface-web" }] };
    }),
    shared("kv_namespaces", { binding: "CACHE", id: "production-kv" }),
    shared("r2_buckets", { binding: "MEDIA", bucket_name: "doriface-media" }),
    edited((staging, production) => {
      production["d1_databases"] = [{ binding: "DB", database_name: "doriface", database_id: "production-d1" }];
      staging["d1_databases"] = [{ binding: "DB", database_name: "doriface-staging", database_id: "production-d1" }];
    }),
    edited((staging, production) => {
      production["d1_databases"] = [{ binding: "DB", database_name: "doriface", database_id: "production-d1" }];
      staging["d1_databases"] = [{ binding: "DB", database_name: "doriface", database_id: "staging-d1" }];
    }),
    edited((staging, production) => {
      production["queues"] = { producers: [{ binding: "JOBS", queue: "doriface-jobs" }] };
      staging["queues"] = { producers: [{ binding: "JOBS", queue: "doriface-jobs" }] };
    }),
    edited((staging, production) => {
      production["queues"] = { consumers: [{ queue: "doriface-jobs" }] };
      staging["queues"] = { consumers: [{ queue: "doriface-jobs" }] };
    }),
    edited((staging) => {
      staging["workflows"] = [{ name: "sync", binding: "SYNC", class_name: "Sync", script_name: "doriface-web" }];
    }),
    edited((staging) => {
      staging["tail_consumers"] = [{ service: "doriface-web" }];
    }),
    shared("hyperdrive", { binding: "PG", id: "production-pg" }),
    shared("vectorize", { binding: "INDEX", index_name: "doriface-index" }),
  ];
  for (const config of configs) expect(targetProblems(config, STAGING)).not.toEqual([]);
});

// The baseline for "production" is the worker the workflow names, not the pull request's own top level: renaming the
// top level in the same edit would otherwise let staging bind the real production worker.
test("a staging check takes the production worker from its job and refuses a renamed top level", () => {
  const renamed = edited((staging, production) => {
    production["name"] = "doriface-web-renamed";
    staging["services"] = [{ binding: "WEB", service: "doriface-web" }];
  });
  expect(targetProblems(renamed, STAGING)).toEqual([
    'the top level\'s worker is "doriface-web-renamed", not doriface-web',
    'services[].service "doriface-web" is the production worker',
  ]);
});

test("a staging section that binds its own resources and workers passes", () => {
  const config = edited((staging, production) => {
    production["kv_namespaces"] = [{ binding: "CACHE", id: "production-kv" }];
    production["d1_databases"] = [{ binding: "DB", database_name: "doriface", database_id: "production-d1" }];
    staging["kv_namespaces"] = [{ binding: "CACHE", id: "staging-kv" }];
    staging["d1_databases"] = [{ binding: "DB", database_name: "doriface-staging", database_id: "staging-d1" }];
    staging["services"] = [{ binding: "WEB", service: "doriface-web-staging" }];
    staging["durable_objects"] = { bindings: [{ name: "ROOM", class_name: "Room" }] };
    production["r2_buckets"] = [{ binding: "MEDIA", bucket_name: "doriface-media" }];
    production["queues"] = { producers: [{ binding: "JOBS", queue: "doriface-jobs" }] };
    staging["r2_buckets"] = [{ binding: "MEDIA", bucket_name: "doriface-media-staging" }];
    staging["queues"] = {
      producers: [{ binding: "JOBS", queue: "doriface-jobs-staging" }],
      consumers: [{ queue: "doriface-jobs-staging" }],
    };
  });
  expect(targetProblems(config, STAGING)).toEqual([]);
  expect(targetProblems(config, PRODUCTION)).toEqual([]);
});
