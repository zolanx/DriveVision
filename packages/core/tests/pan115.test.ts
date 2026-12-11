import { describe, expect, it, vi } from "vitest";
import { Pan115Client, Pan115QrLogin } from "../src/pan115";

const COOKIE = "UID=42_A1_1; CID=cid-value; SEID=seid-value; KID=kid-value";

function jsonResponse(payload: unknown) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

describe("Pan115Client", () => {
  it("lists files with 115 web API pagination and maps directories", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        state: true,
        count: 2,
        data: [
          { cid: "11", pid: "0", n: "Movies", t: "1700000000" },
          {
            fid: "22",
            cid: "0",
            pid: "0",
            n: "movie.mkv",
            s: "123",
            t: "2024-01-02 03:04"
          }
        ]
      })
    );
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    await expect(client.listFiles("0", 100)).resolves.toEqual([
      {
        fid: "11",
        name: "Movies",
        isDirectory: true,
        size: 0,
        parentId: "0",
        updatedAt: 1_700_000_000
      },
      {
        fid: "22",
        name: "movie.mkv",
        isDirectory: false,
        size: 123,
        parentId: "0",
        updatedAt: Date.parse("2024-01-02T03:04:00+08:00") / 1000
      }
    ]);
    const request = fetchImpl.mock.calls[0];
    const url = new URL(String(request?.[0]));
    const headers = new Headers(request?.[1]?.headers);
    expect(url.origin).toBe("https://webapi.115.com");
    expect(url.pathname).toBe("/files");
    expect(url.searchParams.get("cid")).toBe("0");
    expect(url.searchParams.get("aid")).toBe("1");
    expect(headers.get("cookie")).toBe(COOKIE);
    expect(headers.get("user-agent")).toContain("Chrome");
  });

  it("follows 115 file listing pages until the reported count is reached", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const offset = url.searchParams.get("offset");
      if (offset === "0") {
        return jsonResponse({
          state: true,
          count: 3,
          data: [
            { cid: "11", pid: "0", n: "Movies" },
            { fid: "22", cid: "0", pid: "0", n: "one.mkv", s: 10 }
          ]
        });
      }
      return jsonResponse({
        state: true,
        count: 3,
        data: [{ fid: "33", cid: "0", pid: "0", n: "two.mkv", s: 20 }]
      });
    });
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    await expect(client.listFiles("0", 2)).resolves.toHaveLength(3);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(String(fetchImpl.mock.calls[1]?.[0]));
    expect(secondUrl.searchParams.get("offset")).toBe("2");
    expect(secondUrl.searchParams.get("limit")).toBe("2");
  });

  it("serializes concurrent 115 API requests", async () => {
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => {
        releases.push(resolve);
      });
      active -= 1;
      return jsonResponse({ state: true, count: 0, data: [] });
    });
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    const first = client.listFiles("0", 10);
    const second = client.listFiles("0", 10);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    releases.shift()?.();
    await first;
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    releases.shift()?.();
    await second;

    expect(maxActive).toBe(1);
  });

  it("parses share snap data and transfers selected files", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          state: true,
          data: {
            shareinfo: {
              share_title: "Example Show",
              receive_code: "abcd"
            },
            count: 2,
            list: [
              { fid: "100", cid: "0", pid: "0", n: "Show", fc: 0, s: 0 },
              { fid: "101", cid: "0", pid: "0", n: "E01.mkv", fc: 1, s: 100 }
            ]
          }
        })
      )
      .mockResolvedValueOnce(jsonResponse({ state: true }));
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    const share = await client.getShareInfo("https://115.com/s/abc123", "abcd");
    expect(share).toMatchObject({
      cloudClientId: "pan115",
      title: "Example Show",
      shareId: "abc123",
      accessCode: "abcd"
    });
    expect(share.files).toHaveLength(2);
    expect(share.files[0]).toMatchObject({
      fid: "100",
      name: "Show",
      isDirectory: true
    });
    const shareSnapUrl = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(shareSnapUrl.searchParams.get("limit")).toBe("1500");

    await client.saveShare({
      share,
      targetFolderId: "999",
      files: share.files
    });

    const transferCall = fetchImpl.mock.calls[1];
    expect(String(transferCall?.[0])).toBe(
      "https://webapi.115.com/share/receive"
    );
    const body = new URLSearchParams(String(transferCall?.[1]?.body));
    expect(body.get("share_code")).toBe("abc123");
    expect(body.get("receive_code")).toBe("abcd");
    expect(body.get("file_id")).toBe("100,101");
    expect(body.get("cid")).toBe("999");
  });

  it("recovers the receive code for an own share after error 4100008", async () => {
    let snapCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/share/shareinfo") {
        return jsonResponse({
          state: true,
          data: { receive_code: "abcd" }
        });
      }
      snapCalls += 1;
      if (snapCalls === 1) {
        return jsonResponse({
          state: false,
          errno: 4100008,
          error: "请输入接收码"
        });
      }
      return jsonResponse({
        state: true,
        data: {
          shareinfo: { share_title: "Protected Show" },
          count: 1,
          list: [{ fid: "77", cid: "0", pid: "0", n: "E01.mkv", fc: 1, s: 9 }]
        }
      });
    });
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    const share = await client.getShareInfo("https://115.com/s/abc123");

    expect(share).toMatchObject({
      title: "Protected Show",
      accessCode: "abcd"
    });
    const snapUrls = fetchImpl.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => url.pathname === "/share/snap");
    expect(snapUrls).toHaveLength(2);
    expect(snapUrls[0]?.searchParams.get("receive_code")).toBe("");
    expect(snapUrls[1]?.searchParams.get("receive_code")).toBe("abcd");
  });

  it("creates folders, moves, renames and deletes through 115 endpoints", async () => {
    let nextCid = 10;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/files") {
        return jsonResponse({ state: true, count: 0, data: [] });
      }
      if (url.pathname === "/files/add") {
        const cid = String(nextCid);
        nextCid += 1;
        return jsonResponse({ state: true, cid });
      }
      return jsonResponse({ state: true });
    });
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    await expect(client.ensureFolderPath("Library/Shows")).resolves.toBe("11");
    await client.moveFiles(["f1", "f2"], "100");
    await client.renameFile("f1", "renamed.mkv");
    await client.deleteFiles(["f1", "f2"]);

    const requests = fetchImpl.mock.calls.map(([input, init]) => ({
      path: new URL(String(input)).pathname,
      body: new URLSearchParams(String(init?.body))
    }));
    const createRequests = requests.filter((item) => item.path === "/files/add");
    expect(createRequests.map((item) => item.body.get("cname"))).toEqual([
      "Library",
      "Shows"
    ]);
    expect(createRequests.map((item) => item.body.get("pid"))).toEqual(["0", "10"]);
    const move = requests.find((item) => item.path === "/files/move");
    expect(move?.body.get("pid")).toBe("100");
    expect(move?.body.get("fid[0]")).toBe("f1");
    expect(move?.body.get("fid[1]")).toBe("f2");
    const rename = requests.find((item) => item.path === "/files/batch_rename");
    expect(rename?.body.get("files_new_name[f1]")).toBe("renamed.mkv");
    const remove = requests.find((item) => item.path === "/rb/delete");
    expect(remove?.body.get("fid[0]")).toBe("f1");
    expect(remove?.body.get("fid[1]")).toBe("f2");
  });

  it("rejects a share from another client before calling 115", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    await expect(
      client.saveShare({
        share: {
          cloudClientId: "quark",
          title: "Quark share",
          files: [
            {
              fid: "f1",
              name: "movie.mkv",
              isDirectory: false,
              size: 100,
              parentId: "0",
              updatedAt: 0
            }
          ],
          shareId: "quark-share",
          accessToken: "token",
          accessCode: null
        },
        targetFolderId: "999"
      })
    ).rejects.toMatchObject({
      code: "SHARE_INVALID",
      message: "115 账号只能转存 115 分享。"
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reads 115 quota and account identity", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/files/index_info") {
        return jsonResponse({
          state: true,
          data: {
            space_info: {
              all_total: { size: "1000" },
              all_use: { size: "250" },
              all_remain: { size: "750" }
            }
          }
        });
      }
      return jsonResponse({
        state: true,
        data: { user_id: 42, user_name: "115 User" }
      });
    });
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    await expect(client.getQuota()).resolves.toEqual({
      total: 1000,
      used: 250,
      free: 750,
      displayName: "115 User",
      externalAccountId: "42"
    });
  });

  it("maps expired login and invalid shares to app errors", async () => {
    const expired = new Pan115Client({
      cookie: COOKIE,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ state: false, errno: 99, error: "请重新登录" })
      )
    });
    await expect(expired.listFiles()).rejects.toMatchObject({
      code: "CLOUD_CLIENT_AUTH_EXPIRED"
    });

    const invalid = new Pan115Client({
      cookie: COOKIE,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({
          state: false,
          errno: 4100026,
          error: "该文件分享链接不存在或已被删除"
        })
      )
    });
    await expect(
      invalid.getShareInfo("https://115.com/s/abc123", "abcd")
    ).rejects.toMatchObject({ code: "SHARE_INVALID" });
  });

  it("treats HTTP 401 as an expired login without retrying", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("", { status: 401 }));
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    await expect(
      client.getShareInfo("https://115.com/s/abc123")
    ).rejects.toMatchObject({
      code: "CLOUD_CLIENT_AUTH_EXPIRED",
      retryable: false,
      details: { status: 401, scope: "account" }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("treats HTTP 405 as transient risk control, not an expired login", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("", { status: 405 }));
    const client = new Pan115Client({ cookie: COOKIE, fetchImpl });

    await expect(
      client.getShareInfo("https://115.com/s/abc123")
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryable: true,
      retryAfterSeconds: 1800,
      details: { status: 405, scope: "upstream" }
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const cooldown = await client.listAllFiles("0").catch((error) => error);
    expect(cooldown).toMatchObject({
      code: "RATE_LIMITED",
      details: { scope: "upstream", cooldown: true }
    });
    expect(cooldown.retryAfterSeconds).toBeGreaterThan(1700);
    expect(cooldown.retryAfterSeconds).toBeLessThanOrEqual(1800);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("requires UID, CID and SEID before making requests", () => {
    expect(
      () => new Pan115Client({ cookie: "UID=42; CID=cid; KID=kid" })
    ).toThrowError(/UID、CID 或 SEID/);
  });
});

describe("Pan115QrLogin", () => {
  it("creates a scan URL and exchanges confirmed login for cookies", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/1.0/web/1.0/token/") {
        return jsonResponse({
          state: true,
          data: { uid: "uid-1", time: 123, sign: "sign-1" }
        });
      }
      if (url.pathname === "/get/status/") {
        expect(url.searchParams.get("uid")).toBe("uid-1");
        expect(url.searchParams.get("time")).toBe("123");
        expect(url.searchParams.get("sign")).toBe("sign-1");
        return jsonResponse({ state: true, data: { status: 2 } });
      }
      if (url.pathname === "/app/1.0/alipaymini/1.0/login/qrcode/") {
        expect(String(init?.body)).toBe("account=uid-1");
        return jsonResponse({
          state: true,
          data: {
            cookie: {
              UID: "42_A1",
              CID: "cid-value",
              SEID: "seid-value",
              KID: "kid-value"
            }
          }
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    });
    const login = new Pan115QrLogin(fetchImpl);

    const started = await login.start("alipaymini");
    expect(started.url).toBe("https://115.com/scan/dg-uid-1");

    await expect(login.poll(started.session)).resolves.toEqual({
      status: "success",
      cookie:
        "UID=42_A1; CID=cid-value; SEID=seid-value; KID=kid-value; uid=uid-1"
    });
  });
});
