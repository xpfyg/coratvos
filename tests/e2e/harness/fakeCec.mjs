/**
 * Feeds raw `cec-client` stdout lines into a CecBridge instance.
 */
export function feedCecLines(cecBridge, lines) {
  const arr = Array.isArray(lines) ? lines : [lines];
  for (const line of arr) {
    if (typeof cecBridge?.parseLine === "function") {
      cecBridge.parseLine(String(line));
    } else if (typeof cecBridge?.handleLine === "function") {
      cecBridge.handleLine(String(line));
    } else if (cecBridge?.proc?.stdout?.emit) {
      cecBridge.proc.stdout.emit("data", Buffer.from(`${line}\n`));
    }
  }
}
