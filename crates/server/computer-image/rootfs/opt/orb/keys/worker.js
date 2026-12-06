// Sites in this browser that ask for a security key (navigator.credentials, WebAuthn) are answered by the key plugged
// into the owner's own machine: nothing is plugged into this computer. Once attached, Chrome hands every such request
// to this worker, with the page's origin filled in by the browser itself (extensions.remoteDesktopClientOverride), so a
// page cannot claim another site's name. The request goes to orb-key-host, which carries it to the server and from
// there to the owner's app; the app asks the owner, runs it on the key and its answer comes back as the page's result.

const proxy = chrome.webAuthenticationProxy;
const HOST = "com.openrustbot.keys";
/** Requests sent on and not answered yet, by Chrome's request id: "create" or "get". */
const open = new Map();
let port = null;

function complete(kind, details) {
  const done = kind === "create" ? proxy.completeCreateRequest(details) : proxy.completeGetRequest(details);
  done.catch(() => {});
}

function refuse(id, kind, message) {
  complete(kind, { requestId: id, error: { name: "NotAllowedError", message } });
}

function connect() {
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener((m) => {
    const kind = m && open.get(m.id);
    if (!kind) return;
    open.delete(m.id);
    if (typeof m.response === "string") {
      complete(kind, { requestId: m.id, responseJson: m.response });
    } else {
      const error = m.error || {};
      complete(kind, {
        requestId: m.id,
        error: { name: String(error.name || "NotAllowedError"), message: String(error.message || "") },
      });
    }
  });
  // The host keeps this worker alive while it runs; should it end, the requests it held fail and it is started again.
  port.onDisconnect.addListener(() => {
    port = null;
    for (const [id, kind] of open) refuse(id, kind, "The security key could not be reached.");
    open.clear();
    setTimeout(() => port || connect(), 1000);
  });
}

function ask(kind, request) {
  open.set(request.requestId, kind);
  if (!port) connect();
  port.postMessage({ id: request.requestId, kind, options: request.requestDetailsJson });
}

proxy.onCreateRequest.addListener((r) => ask("create", r));
proxy.onGetRequest.addListener((r) => ask("get", r));
proxy.onRequestCanceled.addListener((id) => {
  if (open.delete(id) && port) port.postMessage({ id, cancel: true });
});
// No built-in authenticator (Touch ID, Windows Hello) is offered: only the key on the owner's machine is.
proxy.onIsUvpaaRequest.addListener((r) => proxy.completeIsUvpaaRequest({ requestId: r.requestId, isUvpaa: false }));
proxy.onRemoteSessionStateChange.addListener(() => {});
// Waking with the browser keeps the proxy attached from its first page on.
chrome.runtime.onStartup.addListener(() => {});
chrome.runtime.onInstalled.addListener(() => {});

proxy.attach().catch(() => {});
connect();
