import { devicePatchSchema, type GatewayDevice, type GatewayDevicePatch } from "@/api/mac";
export interface DeviceDraft { name: string; address: string; handled?: boolean }
export function devicePatch(device: GatewayDevice, draft: DeviceDraft): GatewayDevicePatch {
  return devicePatchSchema.parse({ physicalAddress: device.physicalAddress,
    ...(draft.name.trim() !== device.name ? { name: draft.name.trim() } : {}),
    ...(draft.address.trim() !== device.displayIPAddress ? { address: draft.address.trim() } : {}),
    ...(draft.handled !== undefined ? { shouldHandledBySurge: draft.handled } : {}),
  });
}
