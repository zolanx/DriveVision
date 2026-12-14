import { describe, expect, it } from "vitest";
import {
  applyCredentialAuth,
  applyCredentialBodyAuth,
  parseCredentialFields
} from "../src/cloud-drive";

describe("cloud request auth", () => {
  it("parses structured credentials", () => {
    const credential = JSON.stringify({
      accessToken: "access",
      refreshToken: "refresh",
      deviceId: "device"
    });
    expect(parseCredentialFields(credential)).toEqual({
      accessToken: "access",
      refreshToken: "refresh",
      deviceId: "device"
    });
    expect(parseCredentialFields("plain-token")).toEqual({});
  });

  it("injects cookie and bearer credentials", () => {
    const cookieHeaders = new Headers();
    applyCredentialAuth({
      url: new URL("https://example.com/files"),
      headers: cookieHeaders,
      auth: { mode: "cookie", name: "session" },
      credential: "cookie-value",
      credentialType: "cookie"
    });
    expect(cookieHeaders.get("cookie")).toBe("session=cookie-value");

    const bearerHeaders = new Headers();
    applyCredentialAuth({
      url: new URL("https://example.com/files"),
      headers: bearerHeaders,
      auth: { mode: "bearer", field: "accessToken" },
      credential: JSON.stringify({ accessToken: "token-value" }),
      credentialType: "token"
    });
    expect(bearerHeaders.get("authorization")).toBe("Bearer token-value");
  });

  it("injects custom headers, cookies and query values", () => {
    const headers = new Headers({ cookie: "base=value" });
    const url = new URL("https://example.com/files");
    const credential = JSON.stringify({
      token: "token-value",
      device: "device-value",
      session: "session-value",
      queryToken: "query-value"
    });

    applyCredentialAuth({
      url,
      headers,
      auth: {
        mode: "custom",
        bearer: { field: "token" },
        headers: {
          did: { field: "device" },
          "x-prefixed": { field: "token", prefix: "Token" }
        },
        cookies: {
          sid: { field: "session" }
        },
        query: {
          access_token: "queryToken"
        }
      },
      credential,
      credentialType: "token"
    });

    expect(headers.get("authorization")).toBe("Bearer token-value");
    expect(headers.get("did")).toBe("device-value");
    expect(headers.get("x-prefixed")).toBe("Token token-value");
    expect(headers.get("cookie")).toBe("base=value; sid=session-value");
    expect(url.searchParams.get("access_token")).toBe("query-value");
  });

  it("injects JSON and form body fields", () => {
    const auth = {
      mode: "custom" as const,
      body: {
        token: { field: "bodyToken" }
      }
    };
    const credential = JSON.stringify({ bodyToken: "body-value" });

    expect(
      applyCredentialBodyAuth({
        body: JSON.stringify({ existing: true }),
        auth,
        credential
      })
    ).toBe(JSON.stringify({ existing: true, token: "body-value" }));
    expect(
      applyCredentialBodyAuth({
        body: "a=1",
        auth,
        credential
      })
    ).toBe("a=1&token=body-value");
  });

  it("rejects missing fields and incompatible credential modes", () => {
    expect(() =>
      applyCredentialAuth({
        url: new URL("https://example.com/files"),
        headers: new Headers(),
        auth: { mode: "bearer", field: "deviceId" },
        credential: JSON.stringify({ accessToken: "token" }),
        credentialType: "token"
      })
    ).toThrow("网盘凭据缺少字段 deviceId");

    expect(() =>
      applyCredentialAuth({
        url: new URL("https://example.com/files"),
        headers: new Headers(),
        auth: { mode: "bearer" },
        credential: "cookie-value",
        credentialType: "cookie"
      })
    ).toThrow("该网盘账号不是 Token 凭据");
  });

  it("rejects forbidden auth headers", () => {
    expect(() =>
      applyCredentialAuth({
        url: new URL("https://example.com/files"),
        headers: new Headers(),
        auth: { mode: "header", header: "cookie" },
        credential: "value",
        credentialType: "token"
      })
    ).toThrow("插件认证请求头不合法");
  });
});
