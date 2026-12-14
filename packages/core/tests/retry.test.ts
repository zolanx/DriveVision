import { describe, expect, it } from "vitest";
import { retryAsync } from "../src/retry";

describe("retryAsync", () => {
  it("retries retryable failures with increasing delays", async () => {
    const delays: number[] = [];
    let attempts = 0;
    const result = await retryAsync(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error("temporary");
        }
        return "ok";
      },
      {
        attempts: 3,
        delayMs: 100,
        maxDelayMs: 150,
        sleep: async (delay) => {
          delays.push(delay);
        }
      }
    );

    expect(result).toBe("ok");
    expect(attempts).toBe(3);
    expect(delays).toEqual([100, 150]);
  });

  it("stops immediately when the error is not retryable", async () => {
    let attempts = 0;
    await expect(
      retryAsync(
        async () => {
          attempts += 1;
          throw new Error("permanent");
        },
        {
          attempts: 4,
          shouldRetry: () => false,
          sleep: async () => undefined
        }
      )
    ).rejects.toThrow("permanent");
    expect(attempts).toBe(1);
  });
});
