export interface SystemLogEntry {
  id: number;
  ts: string;
  level: "info" | "warn" | "error";
  tag: string;
  message: string;
}

class SystemLogger {
  private entries: SystemLogEntry[] = [];
  private seq = 1;
  private readonly maxEntries = 300;

  public log(level: "info" | "warn" | "error", tag: string, message: string) {
    const entry: SystemLogEntry = {
      id: this.seq++,
      ts: new Date().toISOString(),
      level,
      tag,
      message
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }

  public info(tag: string, message: string) {
    this.log("info", tag, message);
  }

  public warn(tag: string, message: string) {
    this.log("warn", tag, message);
  }

  public error(tag: string, message: string) {
    this.log("error", tag, message);
  }

  public list(limit = 150): SystemLogEntry[] {
    return this.entries.slice(-limit).reverse();
  }

  public clear() {
    this.entries = [];
  }

  public renderMobileHTML(hostName: string): string {
    const rows = this.list(200)
      .map((e) => {
        const color = e.level === "error" ? "#ff453a" : e.level === "warn" ? "#ff9f0a" : "#30d158";
        const time = e.ts.slice(11, 19);
        return `<tr>
          <td class="t">${escapeHtml(time)}</td>
          <td><span class="badge" style="color:${color}">[${escapeHtml(e.tag)}]</span></td>
          <td class="m">${escapeHtml(e.message)}</td>
        </tr>`;
      })
      .join("");

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(hostName)} · 运行日志</title>
  <style>
    body{margin:0;background:#050507;color:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;padding:16px}
    h1{font-size:18px;margin:0 0 12px;display:flex;justify-content:space-between;align-items:center}
    button{background:#1c1c22;color:#fff;border:1px solid rgba(255,255,255,.15);border-radius:999px;padding:6px 14px;font-size:13px}
    table{width:100%;border-collapse:collapse;font-size:12px;line-height:1.45}
    td{padding:7px 6px;border-bottom:1px solid rgba(255,255,255,.08);vertical-align:top}
    .t{color:rgba(255,255,255,.5);white-space:nowrap;font-variant-numeric:tabular-nums}
    .badge{font-weight:600;white-space:nowrap}
    .m{word-break:break-word}
  </style>
</head>
<body>
  <h1><span>${escapeHtml(hostName)} 运行日志</span><button onclick="location.reload()">刷新</button></h1>
  <table>${rows || '<tr><td class="t">暂无日志记录</td></tr>'}</table>
</body>
</html>`;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export const sysLog = new SystemLogger();
