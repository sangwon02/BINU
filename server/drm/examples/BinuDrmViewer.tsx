/** Minimal integration example; production code lives in app-rn/src/features/media/drm-viewer-modal.tsx.
 * Call client.open() once outside render; the launch POST body is single-use. Never log it.
 */
import React, { useEffect, useRef } from "react";
import { AppState, View } from "react-native";
import { WebView } from "react-native-webview";
import type { OpenViewer } from "./client";

type Props = {
  viewer: OpenViewer;
  drmOrigin: string;
  closeViewer: (viewerId: string) => Promise<void>;
  // Re-read local .binu, recheck/unwrap K_author if secret, call client.page(),
  // encode the JPEG as base64 in RAM, and erase buffers. Never return file keys.
  renderPage: (page: number) => Promise<string>;
  onClose: () => void;
};

export function BinuDrmViewer({
  viewer,
  drmOrigin,
  closeViewer,
  renderPage,
  onClose,
}: Props) {
  const closed = useRef(false);
  const webView = useRef<WebView>(null);
  const latestRequest = useRef(0);
  const callbacks = useRef({ closeViewer, onClose });
  callbacks.current = { closeViewer, onClose };
  const origin = new URL(drmOrigin).origin;
  const launch = new URL(viewer.viewer_url);
  const valid =
    origin.startsWith("https://") &&
    launch.origin === origin &&
    launch.pathname === "/viewer" &&
    !launch.search &&
    !launch.hash &&
    !launch.username &&
    !launch.password &&
    viewer.viewer_method === "POST" &&
    viewer.page_transport === "native-upload-v1" &&
    viewer.viewer_headers?.["Content-Type"] ===
      "application/x-www-form-urlencoded" &&
    /^ticket=[A-Za-z0-9_-]{32,128}$/.test(viewer.viewer_body);

  function close() {
    if (closed.current) return;
    closed.current = true;
    void callbacks.current.closeViewer(viewer.viewer_id).catch(() => {});
    callbacks.current.onClose();
  }

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state !== "active") close();
    });
    return () => {
      listener.remove();
      if (!closed.current) {
        closed.current = true;
        void callbacks.current.closeViewer(viewer.viewer_id).catch(() => {});
      }
    };
  }, [viewer.viewer_id]);

  if (!valid) return <View />;
  return (
    <WebView
      ref={webView}
      source={{
        uri: viewer.viewer_url,
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: viewer.viewer_body,
      }}
      originWhitelist={[origin]}
      onShouldStartLoadWithRequest={({ url }) => {
        try {
          const next = new URL(url);
          return (
            next.origin === origin &&
            next.pathname === "/viewer" &&
            !next.search &&
            !next.hash
          );
        } catch {
          return false;
        }
      }}
      incognito
      cacheEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never"
      javaScriptCanOpenWindowsAutomatically={false}
      onFileDownload={() => close()}
      onError={() => close()}
      onHttpError={() => close()}
      onMessage={(event) => {
        try {
          if (closed.current) return;
          // Android may report the source origin instead of the full /viewer URL.
          const source = new URL(event.nativeEvent.url);
          if (source.origin !== origin || source.username || source.password ||
              source.search || source.hash ||
              (source.pathname !== '/' && source.pathname !== '/viewer')) return;
          const value = JSON.parse(event.nativeEvent.data);
          if (value.type === "binu.drm.closed")
            close();
          if (value.type !== "binu.drm.page" || value.viewerId !== viewer.viewer_id ||
              !Number.isSafeInteger(value.requestId) || value.requestId <= latestRequest.current ||
              !Number.isInteger(value.page) || value.page < 1 || value.page > viewer.pages) return;
          latestRequest.current = value.requestId;
          void renderPage(value.page).then((pixels) => {
            if (closed.current || latestRequest.current !== value.requestId) return;
            webView.current?.postMessage(JSON.stringify({ type: "binu.drm.page.result",
              viewerId: viewer.viewer_id, requestId: value.requestId, pixels }));
          }).catch(() => close());
        } catch {
          /* Ignore messages not matching the viewer protocol. */
        }
      }}
    />
  );
}
