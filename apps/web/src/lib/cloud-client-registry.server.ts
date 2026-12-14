import "server-only";
import {
  cloudClientDefinitionFromCapability,
  registerCloudClientDefinitions,
  type CloudClientDefinition,
  type PluginCloudClientCapability
} from "@drivevision/core";
import { listPluginCapabilities } from "./plugin-capabilities.server";

export async function loadCloudClientDefinitions(): Promise<
  CloudClientDefinition[]
> {
  const capabilities = await listPluginCapabilities({
    type: "cloud-client",
    status: "active"
  });
  const definitions = capabilities
    .map((capability) => capability.descriptor)
    .filter(
      (descriptor): descriptor is PluginCloudClientCapability =>
        descriptor.type === "cloud-client"
    )
    .map(cloudClientDefinitionFromCapability)
    .sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  registerCloudClientDefinitions(definitions);
  return definitions;
}
