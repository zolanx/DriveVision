import {
  listCloudAccounts,
  listCloudClients
} from "@/lib/cloud-accounts.server";
import { orderAccountsByDriveOrder } from "@drivevision/core";
import { AccountManager } from "@/components/account-manager";
import { readGlobalDriveOrder } from "@/lib/drive-order.server";

export const metadata = { title: "网盘客户端" };

export default async function AccountsPage() {
  const [accounts, clients] = await Promise.all([
    listCloudAccounts(),
    listCloudClients()
  ]);
  const driveOrder = await readGlobalDriveOrder(accounts);
  return (
    <AccountManager
      accounts={orderAccountsByDriveOrder(accounts, driveOrder)}
      clients={clients}
      initialDriveOrder={driveOrder}
    />
  );
}
