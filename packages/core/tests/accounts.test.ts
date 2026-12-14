import { describe, expect, it } from "vitest";
import { planAccountAssignments } from "../src/accounts";

const accounts = [
  {
    id: 1,
    cloudClientId: "quark" as const,
    displayName: "A",
    status: "connected" as const,
    quotaTotal: 100,
    quotaUsed: 90
  },
  {
    id: 2,
    cloudClientId: "quark" as const,
    displayName: "B",
    status: "connected" as const,
    quotaTotal: 100,
    quotaUsed: 10
  }
];

describe("target account assignment", () => {
  it("keeps every account when one client has multiple connected accounts", () => {
    const quarkAccounts = [
      accounts[0]!,
      accounts[1]!,
      {
        id: 3,
        cloudClientId: "uc" as const,
        displayName: "UC",
        status: "connected" as const,
        quotaTotal: 100,
        quotaUsed: 0
      }
    ];
    expect(
      planAccountAssignments({
        accounts: quarkAccounts,
        targetAccountId: 2,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 5 }]
      })
    ).toEqual([{ accountId: 2, units: [{ key: "e1", sizeBytes: 5 }] }]);
    expect(
      planAccountAssignments({
        accounts: quarkAccounts,
        targetAccountId: null,
        cloudClientId: "uc",
        units: [{ key: "e1", sizeBytes: 5 }]
      })
    ).toEqual([{ accountId: 3, units: [{ key: "e1", sizeBytes: 5 }] }]);
  });

  it("uses only the specified account", () => {
    expect(
      planAccountAssignments({
        accounts,
        targetAccountId: 1,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 5 }]
      })
    ).toEqual([{ accountId: 1, units: [{ key: "e1", sizeBytes: 5 }] }]);
  });

  it("fails when the specified account is too small", () => {
    expect(() =>
      planAccountAssignments({
        accounts,
        targetAccountId: 1,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 20 }]
      })
    ).toThrow(/空间不足/);
  });

  it("rejects a target account from another client", () => {
    expect(() =>
      planAccountAssignments({
        accounts: [
          ...accounts,
          {
            id: 3,
            cloudClientId: "uc" as const,
            displayName: "UC",
            status: "connected" as const,
            quotaTotal: 100,
            quotaUsed: 0
          }
        ],
        targetAccountId: 3,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 5 }]
      })
    ).toThrow(/不可用/);
  });

  it("prefers a single account that can hold everything", () => {
    expect(
      planAccountAssignments({
        accounts,
        targetAccountId: null,
        cloudClientId: "quark",
        units: [
          { key: "e1", sizeBytes: 10 },
          { key: "e2", sizeBytes: 10 }
        ]
      })
    ).toEqual([
      {
        accountId: 2,
        units: [
          { key: "e1", sizeBytes: 10 },
          { key: "e2", sizeBytes: 10 }
        ]
      }
    ]);
  });

  it("uses the configured account order first", () => {
    const equalAccounts = [
      { ...accounts[0]!, quotaTotal: 100, quotaUsed: 10 },
      { ...accounts[1]!, quotaTotal: 100, quotaUsed: 10 }
    ];
    expect(
      planAccountAssignments({
        accounts: equalAccounts,
        targetAccountId: null,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 5 }],
        accountOrder: [2, 1]
      })
    ).toEqual([{ accountId: 2, units: [{ key: "e1", sizeBytes: 5 }] }]);
  });

  it("keeps the target account ahead of the configured order", () => {
    expect(
      planAccountAssignments({
        accounts,
        targetAccountId: 1,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 5 }],
        accountOrder: [2, 1]
      })
    ).toEqual([{ accountId: 1, units: [{ key: "e1", sizeBytes: 5 }] }]);
  });

  it("splits across accounts only when a single disk cannot cover everything", () => {
    const splitAccounts = [
      { ...accounts[0]!, quotaUsed: 55 },
      { ...accounts[1]!, quotaUsed: 10 }
    ];
    const result = planAccountAssignments({
      accounts: splitAccounts,
      targetAccountId: null,
      cloudClientId: "quark",
      units: [
        { key: "e1", sizeBytes: 60 },
        { key: "e2", sizeBytes: 40 }
      ]
    });
    expect(result).toHaveLength(2);
    expect(new Set(result.flatMap((entry) => entry.units.map((unit) => unit.key)))).toEqual(
      new Set(["e1", "e2"])
    );
  });

  it("tries an account with unknown quota instead of treating it as full", () => {
    const unknown = [
      {
        ...accounts[0]!,
        quotaTotal: null,
        quotaUsed: null
      },
      accounts[1]!
    ];
    expect(
      planAccountAssignments({
        accounts: unknown,
        targetAccountId: null,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 50 }]
      })
    ).toEqual([{ accountId: 2, units: [{ key: "e1", sizeBytes: 50 }] }]);
    expect(
      planAccountAssignments({
        accounts: [unknown[0]!],
        targetAccountId: null,
        cloudClientId: "quark",
        units: [{ key: "e1", sizeBytes: 50 }]
      })
    ).toEqual([{ accountId: unknown[0]!.id, units: [{ key: "e1", sizeBytes: 50 }] }]);
  });
});
