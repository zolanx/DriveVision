import { PluginCatalog } from "@/components/plugin-catalog";
import { getPluginCatalogData } from "@/lib/plugin-catalog.server";

export const metadata = { title: "插件" };

export default async function PluginsPage() {
  return <PluginCatalog catalog={await getPluginCatalogData()} />;
}
