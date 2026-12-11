import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../src/errors";
import { Pan115Client } from "../src/pan115";
import {
  CloudDriveAdapterRegistry,
  QuarkClient,
  UcClient,
  UcQrLogin,
  cloudDriveAdapterRegistry,
  createCloudDriveClient
} from "../src/quark";

function listResponse() {
  return new Response(
    JSON.stringify({
      status: 200,
      code: 0,
      data: { list: [{ fid: "f1", file_name: "movie.mp4", dir: false, size: 10 }] }
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function memberResponse() {
  return new Response(
    JSON.stringify({
      status: 200,
      code: 0,
      data: {
        total_capacity: 6_597_090_738_176,
        use_capacity: 123_456_789,
        nickname: "Quark User",
        member_id: "member-1"
      }
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

describe("QuarkClient quota", () => {
  it("parses used capacity from the member use_capacity field", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(memberResponse());
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(client.getQuota()).resolves.toEqual({
      total: 6_597_090_738_176,
      used: 123_456_789,
      free: 6_597_090_738_176 - 123_456_789,
      displayName: "Quark User",
      externalAccountId: "member-1"
    });
    expect(fetchImpl.mock.calls[0]?.[0]).toContain("/member?");
  });
});

describe("QuarkClient playback", () => {
  it("requests a fresh file download URL for STRM proxying", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 200,
          code: 0,
          data: [{ download_url: "https://cdn.example.com/movie.mkv" }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    const client = new QuarkClient({ cookie: "__pus=cookie-value", fetchImpl });

    await expect(client.getStreamSource("f1")).resolves.toMatchObject({
      url: "https://cdn.example.com/movie.mkv",
      headers: { cookie: "__pus=cookie-value" }
    });
    expect(fetchImpl.mock.calls[0]?.[0]).toContain("/file/download?");
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(String(fetchImpl.mock.calls[0]?.[1]?.body)).toContain('"fids":["f1"]');
  });

  it("uses cookies refreshed by the download response for the direct stream", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 200,
          code: 0,
          data: [{ download_url: "https://cdn.example.com/movie.mkv" }]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "set-cookie": "__puus=refreshed; Path=/; HttpOnly"
          }
        }
      )
    );
    const client = new QuarkClient({ cookie: "__pus=test", fetchImpl });

    const source = await client.getStreamSource("f1");

    expect(source.headers?.cookie).toContain("__pus=test");
    expect(source.headers?.cookie).toContain("__puus=refreshed");
  });
});

describe("QuarkClient transcoded playback", () => {
  it("selects the highest progressive variant within the source resolution", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 200,
          code: 0,
          data: {
            meta: { width: 3840, height: 2160 },
            video_list: [
              {
                resolution: "super",
                trans_status: "success",
                accessable: true,
                video_info: {
                  width: 1440,
                  height: 810,
                  format: "mkv",
                  url: "https://video.example.com/super.mkv"
                }
              },
              {
                resolution: "4k",
                trans_status: "success",
                accessable: true,
                video_info: {
                  width: 3840,
                  height: 2160,
                  format: "mkv",
                  url: "https://video.example.com/4k.mkv"
                }
              },
              {
                resolution: "high",
                trans_status: "success",
                accessable: true,
                video_info: {
                  width: 960,
                  height: 540,
                  format: "mkv",
                  url: "https://video.example.com/high.mkv"
                }
              }
            ]
          }
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "set-cookie": "Video-Auth=play-token; Path=/; HttpOnly"
          }
        }
      )
    );
    const client = new QuarkClient({ cookie: "__pus=old", fetchImpl });

    const source = await client.getTranscodedStreamSource("f1");
    expect(source).toMatchObject({
      url: "https://video.example.com/4k.mkv",
      contentType: "video/x-matroska"
    });
    expect(source?.headers?.cookie).toContain("Video-Auth=play-token");
    expect(fetchImpl.mock.calls[0]?.[0]).toContain("/file/v2/play?");
    expect(String(fetchImpl.mock.calls[0]?.[1]?.body)).toContain(
      '"supports":"fmp4"'
    );
  });

  it("returns null when only HLS variants are available", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 200,
          code: 0,
          data: {
            meta: { width: 1920, height: 1080 },
            video_list: [
              {
                resolution: "super",
                trans_status: "raw",
                accessable: true,
                video_info: {
                  width: 1920,
                  height: 1080,
                  format: "m3u8",
                  url: "https://video.example.com/master.m3u8"
                }
              }
            ]
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(client.getTranscodedStreamSource("f1")).resolves.toBeNull();
  });

  it("does not use the Quark play endpoint for UC", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = new UcClient({ cookie: "c", fetchImpl });

    await expect(client.getTranscodedStreamSource("f1")).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("QuarkClient share errors", () => {
  it("treats a share token 404 as an invalid non-retryable share", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("missing", { status: 404 }));
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(
      client.getShareInfo("https://pan.quark.cn/s/missing")
    ).rejects.toMatchObject({
      code: "SHARE_INVALID",
      retryable: false
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("treats a share detail 404 as invalid without retrying", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 200,
            code: 0,
            data: { stoken: "share-token" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(new Response("missing", { status: 404 }));
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(
      client.getShareInfo("https://pan.quark.cn/s/missing")
    ).rejects.toMatchObject({
      code: "SHARE_INVALID",
      retryable: false
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([400, 403, 404, 410, 422])(
    "treats a share HTTP %i as invalid without retrying",
    async (status) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("unavailable", { status }));
      const client = new QuarkClient({ cookie: "c", fetchImpl });

      await expect(
        client.getShareInfo("https://pan.quark.cn/s/unavailable")
      ).rejects.toMatchObject({
        code: "SHARE_INVALID",
        retryable: false,
        details: { status, scope: "share" }
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  );

  it("treats a share HTTP 401 as an account problem", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("expired", { status: 401 }));
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(
      client.getShareInfo("https://pan.quark.cn/s/unavailable")
    ).rejects.toMatchObject({
      code: "CLOUD_CLIENT_AUTH_EXPIRED",
      retryable: false,
      details: { status: 401, scope: "account" }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("treats a share HTTP 429 as an upstream rate limit", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("busy", { status: 429 }));
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(
      client.getShareInfo("https://pan.quark.cn/s/busy")
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryable: true,
      details: { status: 429, scope: "upstream" }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([407, 408, 425, 500, 502])(
    "treats a share HTTP %i as an upstream failure",
    async (status) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("unavailable", { status }));
      const client = new QuarkClient({ cookie: "c", fetchImpl });

      await expect(
        client.getShareInfo("https://pan.quark.cn/s/unavailable")
      ).rejects.toMatchObject({
        code: "CLOUD_CLIENT_UPSTREAM_ERROR",
        retryable: true,
        details: { status, scope: "upstream" }
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  );

  it("treats a rejected share save as invalid", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("blocked", { status: 403 }));
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(
      client.saveShare({
        share: {
          cloudClientId: "quark",
          title: "test",
          files: [
            {
              fid: "f1",
              name: "movie.mp4",
              isDirectory: false,
              size: 10,
              parentId: "0",
              updatedAt: 0,
              shareFidToken: "file-token"
            }
          ],
          shareId: "share-id",
          accessToken: "share-token",
          accessCode: null
        },
        targetFolderId: "folder-id"
      })
    ).rejects.toMatchObject({
      code: "SHARE_INVALID",
      retryable: false,
      details: { status: 403, scope: "share" }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("QuarkClient retries", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries GET requests after 403 responses", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("blocked", { status: 403 }))
      .mockResolvedValueOnce(new Response("blocked", { status: 403 }))
      .mockResolvedValueOnce(listResponse());
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    const pending = client.listFiles("0");
    await vi.advanceTimersByTimeAsync(3_000);
    const files = await pending;

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(files).toHaveLength(1);
  });

  it("does not retry expired credentials", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("expired", { status: 401 }));
    const client = new QuarkClient({ cookie: "c", fetchImpl });

    await expect(client.listFiles("0")).rejects.toMatchObject({
      code: "CLOUD_CLIENT_AUTH_EXPIRED"
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("client-specific cloud drive clients", () => {
  it("uses UC endpoints for the UC adapter", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(memberResponse());
    const client = new UcClient({ cookie: "c", fetchImpl });

    await expect(client.getQuota()).resolves.toMatchObject({
      total: 6_597_090_738_176
    });
    expect(fetchImpl.mock.calls[0]?.[0]).toContain("https://pc-api.uc.cn/1/clouddrive/member");
    expect(fetchImpl.mock.calls[0]?.[0]).toContain("pr=UCBrowser");
  });

  it("creates the 115 adapter", () => {
    const client = createCloudDriveClient({
      cloudClientId: "pan115",
      cookie: "UID=1_A1_1; CID=cid; SEID=seid"
    });

    expect(client).toBeInstanceOf(Pan115Client);
  });

  it("rejects providers without an adapter", () => {
    expect(() =>
      createCloudDriveClient({ cloudClientId: "guangya", cookie: "c" })
    ).toThrow(AppError);
    try {
      createCloudDriveClient({ cloudClientId: "guangya", cookie: "c" });
    } catch (error) {
      expect(error).toMatchObject({ code: "CLOUD_CLIENT_NOT_SUPPORTED" });
    }
  });

  it("registers adapter factories and rejects duplicate registrations", () => {
    const registry = new CloudDriveAdapterRegistry();
    const factory = (input: { cookie: string; fetchImpl?: typeof fetch }) =>
      new QuarkClient(input);

    registry.register("quark", factory);
    expect(() => registry.register("quark", factory)).toThrow(
      "already registered: quark"
    );
    expect(cloudDriveAdapterRegistry.list()).toEqual([
      "quark",
      "uc",
      "pan115"
    ]);
  });
});

describe("UcQrLogin", () => {
  it("uses the UC web QR flow and returns the web cookie", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/getTokenForQrcodeLogin")) {
        const headers = new Headers({
          "content-type": "application/json"
        });
        headers.append("set-cookie", "ctoken=initial; path=/");
        return new Response(
          JSON.stringify({
            status: 2_000_000,
            data: { members: { token: "qr-token" } }
          }),
          { status: 200, headers }
        );
      }
      if (url.pathname.endsWith("/getServiceTicketByQrcodeToken")) {
        expect(url.searchParams.get("token")).toBe("qr-token");
        return new Response(
          JSON.stringify({
            status: 2_000_000,
            data: { members: { service_ticket: "service-ticket" } }
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" }
          }
        );
      }
      if (url.hostname === "drive.uc.cn") {
        expect(url.searchParams.get("st")).toBe("service-ticket");
        const headers = new Headers({
          "content-type": "application/json"
        });
        headers.append("set-cookie", "__pus=pus-value; path=/");
        headers.append("set-cookie", "__puus=puus-value; path=/");
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const login = new UcQrLogin(fetchImpl);

    const started = await login.start();
    expect(started.url).toContain("token=qr-token");
    expect(started.url).toContain("client_id=381");

    await expect(login.poll(started.session)).resolves.toEqual({
      status: "success",
      cookie:
        "ctoken=initial; __pus=pus-value; __puus=puus-value"
    });
  });
});
