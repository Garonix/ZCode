import { CuaHelperError } from "./broker.js";

export async function startInProcessComputerUseBroker(_options) {
  throw new CuaHelperError(
    "helper_unavailable",
    "Computer Use in-process broker is not available in this build.",
  );
}
