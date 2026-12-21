/**
 * onnxruntime-node 1.31.1 collects telemetry and sends it to Microsoft (mobile.events.data.microsoft.com) unless
 * ORT_DISABLE_TELEMETRY is set in the environment of the process before the library starts. A thread has a copy of the
 * environment, which the library does not read, so only the main thread can switch it off.
 */
export function switchOffTelemetry(): void {
  process.env.ORT_DISABLE_TELEMETRY = '1';
}

export const telemetryIsOff = () => process.env.ORT_DISABLE_TELEMETRY === '1';
