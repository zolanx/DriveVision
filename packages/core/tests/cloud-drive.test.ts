import { describe, expect, it } from "vitest";
import {
  applyCloudRequestAuth,
  parseCredentialFields,
  resolveCredentialValue
} from "../src/cloud-drive";

describe("cloud request auth", () => {
  it("parses structured credentials and supports fallback values", () => {
    const credential = JSON.stringify({
      accessToken: "access",
      refreshToken: "refresh",
      deviceId: "device"
    });
    const fields = parseCredentialFields(credential);

    expect(fields).toEqual({
      accessToken: "access",
      refreshToken: "refresh",
      deviceId: "device"
    });
    expect(
      resolveCredentialValue(credential, { field: "accessToken" }, fields)
    ).toBe("access");
    expect(
      resolveCredentialValue(credential, {
        field: "missing",
        fallback: true
      })
    ).toBe(credential);
  });

  it("injects cookie and bearer credentials", () => {
    const cookieHeaders = new Headers();
    expect(
      applyCloudRequestAuth({
        url: new URL("https://example.com/files"),
        headers: cookieHeaders,
        auth: { mode: "cookie", name: "session" },
        credential: "cookie-value",
        credentialType: "cookie"
      })
    ).toEqual({ bodyFields: [] });
    expect(cookieHeaders.get("cookie")).toBe("session=cookie-value");

    const bearerHeaders = new Headers();
    applyCloudRequestAuth({
      url: new URL("https://example.com/files"),
      headers: bearerHeaders,
      auth: { mode: "bearer", field: "accessToken" },
      credential: JSON.stringify({ accessToken: "token-value" }),
      credentialType: "token"
    });
    expect(bearerHeaders.get("authorization")).toBe("Bearer token-value");
  });

  it("injects custom headers, cookies, query values and body fields", () => {
    const headers = new Headers({ cookie: "existing=1" });
    const url = new URL("https://example.com/files");
    const credential = JSON.stringify({
      token: "token-value",
      device: "device-value",
      session: "session-value",
      queryToken: "query-value",
      bodyToken: "body-value"
    });

    const result = applyCloudRequestAuth({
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
        },
        body: {
          token: { field: "bodyToken" }
        }
      },
      credential,
      credentialType: "token"
    });

    expect(headers.get("authorization")).toBe("Bearer token-value");
    expect(headers.get("did")).toBe("device-value");
    expect(headers.get("x-prefixed")).toBe("Token token-value");
    expect(headers.get("cookie")).toBe("existing=1; sid=session-value");
    expect(url.searchParams.get("access_token")).toBe("query-value");
    expect(result.bodyFields).toEqual([["token", "body-value"]]);
  });

  it("rejects missing structured fields and incompatible credential modes", () => {
    expect(() =>
      resolveCredentialValue(
        JSON.stringify({ accessToken: "token" }),
        { field: "deviceId" }
      )
    ).toThrow("凭据缺少字段 deviceId");

    expect(() =>
      applyCloudRequestAuth({
        url: new URL("https://example.com/files"),
        headers: new Headers(),
        auth: { mode: "bearer" },
        credential: "cookie-value",
        credentialType: "cookie"
      })
    ).toThrow("该网盘账号不是 Token 凭据");
  });
});
