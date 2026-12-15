declare module "*vendor/loomr/web/dist/embed.js" {
  export interface LoomrRequest {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array | null;
    signal?: AbortSignal;
  }

  export interface LoomrResponse {
    status: number;
    headers: Record<string, string>;
    bodyText(): Promise<string>;
    bodyBytes(): Promise<Uint8Array>;
  }

  export interface LoomrTransport {
    request(req: LoomrRequest): Promise<LoomrResponse>;
    stream?(req: LoomrRequest & { body?: string }): Promise<Response | null>;
    resolvePicUrl(url: string): Promise<string>;
    revokeAllPics?(): void;
  }

  export interface LoomrThemeBridge {
    dark(): boolean;
    toggle(): void;
    subscribe(listener: (dark: boolean) => void): () => void;
  }

  export interface MountLoomrOptions {
    transport?: LoomrTransport;
    theme?: LoomrThemeBridge;
    onOpenTerminal?: (terminalId: string) => void;
  }

  export interface MountedLoomr {
    dispose(): void;
    refresh(): void;
  }

  export function mountLoomr(container: HTMLElement, options?: MountLoomrOptions): MountedLoomr;
}

declare module "*vendor/loomr/web/dist/embed.css?raw" {
  const css: string;
  export default css;
}
