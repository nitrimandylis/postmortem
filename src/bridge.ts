// Runs inside the desktop app's window, before app.html's own script.
// It gives the page `window.desktopApi`, which passes a request straight to handle() in server.ts
// through Electrobun's messaging, so the app needs no web server and no port.

import { Electroview, type RPCSchema } from "electrobun/view";

export type ApiRequest = { path: string; body?: unknown };
export type ApiAnswer = { ok: boolean; result: any };
export type Bridge = {
  bun: RPCSchema<{ requests: { api: { params: ApiRequest; response: ApiAnswer } } }>;
  webview: RPCSchema;
};

const rpc = Electroview.defineRPC<Bridge>({
  maxRequestTime: Infinity, // an analysis can take minutes, and the default gives up after a second
  handlers: { requests: {}, messages: {} },
});
new Electroview({ rpc });

(window as any).desktopApi = (request: ApiRequest) => rpc.request.api(request);
