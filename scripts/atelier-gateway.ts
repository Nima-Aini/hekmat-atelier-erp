import { readGatewayConfig } from "../src/lib/atelierGateway";
import { createAtelierGateway } from "../src/lib/atelierGatewayHttp";

import { activeGatewayConfig, readRegistrySettings } from "../src/lib/atelierTrustedRoutes";

const cfg = readGatewayConfig();
if (!cfg) {
  console.error("Atelier gateway is disabled. See docs/atelier-gateway.md.");
  process.exitCode = 1;
} else {
  const registry = readRegistrySettings(process.env, cfg);
  const server = createAtelierGateway(cfg, registry ? () => activeGatewayConfig(cfg, registry) : undefined);
  server.on("error", () => { console.error("Atelier gateway could not listen on its configured loopback port."); process.exitCode = 1; });
  server.listen(cfg.listenPort, "127.0.0.1", () => console.log("Atelier gateway is listening on loopback."));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => server.close());
  }
}
