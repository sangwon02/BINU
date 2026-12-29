/** Integration helper for the BINU app. No BINU JWT is passed to the WebView. */
export type OpenViewer = {
  viewer_id: string;
  viewer_url: string;
  viewer_method: "POST";
  page_transport: "native-upload-v1";
  viewer_headers: { "Content-Type": "application/x-www-form-urlencoded" };
  viewer_body: string;
  ticket_expires: number;
  expires: number;
  name: string;
  pages: number;
};

export function createDrmClient(origin: string, getBinuToken: () => string) {
  const base = new URL(origin);
  if (
    base.protocol !== "https:" ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  ) {
    throw new Error("Use a configured HTTPS DRM origin");
  }
  async function request(path: string, method = "GET", body?: BodyInit, readers?: string[]) {
    const token = getBinuToken();
    if (!token) throw new Error("BINU login required");
    const response = await fetch(base.origin + path, {
      method,
      body,
      credentials: "omit",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-DRM-Request": "1",
        ...(readers ? { "X-DRM-Readers": JSON.stringify(readers) } : {}),
        ...(body !== undefined
          ? { "Content-Type": "application/octet-stream" }
          : {}),
      },
    });
    if (!response.ok)
      throw new Error(`DRM request failed (${response.status})`);
    return response;
  }
  return {
    async protect(filename: string, bytes: BodyInit, readers: string[] = []) {
      const query = new URLSearchParams({
        filename,
      });
      const response = await request(`/v1/files?${query}`, "POST", bytes, readers);
      const fileId = response.headers.get("X-Document-ID");
      if (!fileId) throw new Error("Missing DRM file ID");
      return { fileId, encryptedBytes: await response.arrayBuffer() };
    },
    async open(encryptedBytes: BodyInit): Promise<OpenViewer> {
      const response = await request("/v1/viewers", "POST", encryptedBytes);
      const result: OpenViewer = await response.json();
      const launch = new URL(result.viewer_url);
      if (
        launch.origin !== base.origin ||
        launch.pathname !== "/viewer" ||
        launch.search ||
        launch.hash ||
        launch.username ||
        launch.password ||
        result.viewer_method !== "POST" ||
        result.page_transport !== "native-upload-v1" ||
        result.viewer_headers?.["Content-Type"] !==
          "application/x-www-form-urlencoded" ||
        !/^ticket=[A-Za-z0-9_-]{32,128}$/.test(result.viewer_body)
      ) {
        throw new Error("Unexpected viewer origin");
      }
      return result;
    },
    async close(viewerId: string) {
      await request(`/v1/viewers/${encodeURIComponent(viewerId)}`, "DELETE");
    },
    async page(viewerId: string, page: number, encryptedBytes: BodyInit) {
      if (!/^[A-Za-z0-9_-]{32}$/.test(viewerId) || !Number.isInteger(page) || page < 1)
        throw new Error("Invalid page request");
      const response = await request(`/v1/viewers/${viewerId}/pages/${page}`, "POST", encryptedBytes);
      if (response.headers.get("content-type") !== "image/jpeg")
        throw new Error("Invalid page response");
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
