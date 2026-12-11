import { describe, expect, it } from "vitest";
import {
  groupAccountsByDriveOrder,
  normalizeDriveOrder,
  orderAccountsByDriveOrder,
  orderSearchCloudClients
} from "../src/drive-order";

const accounts = [
  {
    id: 11,
    cloudClientId: "quark" as const,
    displayName: "夸克 A"
  },
  {
    id: 21,
    cloudClientId: "pan115" as const,
    displayName: "115 A"
  },
  {
    id: 12,
    cloudClientId: "quark" as const,
    displayName: "夸克 B"
  }
];

describe("drive order", () => {
  it("defaults to the natural client and account order", () => {
    const order = normalizeDriveOrder(null, accounts);
    expect(order.cloudClientOrder.slice(0, 3)).toEqual(["quark", "pan115", "uc"]);
    expect(order.accountOrder).toEqual([11, 12, 21]);
    expect(groupAccountsByDriveOrder(accounts, order)).toEqual([
      { cloudClientId: "quark", accounts: [accounts[0], accounts[2]] },
      { cloudClientId: "pan115", accounts: [accounts[1]] }
    ]);
  });

  it("applies client and account overrides", () => {
    const order = normalizeDriveOrder(
      {
        cloudClientOrder: ["pan115", "quark"],
        accountOrder: [12, 21, 11]
      },
      accounts
    );
    expect(order.cloudClientOrder.slice(0, 2)).toEqual(["pan115", "quark"]);
    expect(order.accountOrder).toEqual([21, 12, 11]);
    expect(orderAccountsByDriveOrder(accounts, order).map((account) => account.id)).toEqual([
      21, 12, 11
    ]);
  });

  it("orders only the available search providers", () => {
    const order = normalizeDriveOrder(
      { cloudClientOrder: ["uc", "pan115", "quark"] },
      accounts
    );
    expect(orderSearchCloudClients(["quark", "pan115", "uc"], order)).toEqual([
      "uc",
      "pan115",
      "quark"
    ]);
  });
});
