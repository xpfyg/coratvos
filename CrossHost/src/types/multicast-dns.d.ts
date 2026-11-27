declare module "multicast-dns" {
  import type { EventEmitter } from "node:events";

  export interface MdnsAnswer {
    name: string;
    type: "A" | "AAAA" | "PTR" | "SRV" | "TXT" | "HINFO" | string;
    class?: "IN" | number;
    ttl?: number;
    flush?: boolean;
    data: unknown;
  }

  export interface MdnsQuestion {
    name: string;
    type: string;
    class?: number | string;
  }

  export interface MdnsPacket {
    type?: "query" | "response";
    questions?: MdnsQuestion[];
    answers?: MdnsAnswer[];
    additionals?: MdnsAnswer[];
    authorities?: MdnsAnswer[];
  }

  export interface MdnsOptions {
    multicast?: boolean;
    interface?: string;
    port?: number;
    ip?: string;
    ttl?: number;
    loopback?: boolean;
    reuseAddr?: boolean;
  }

  export interface MdnsInstance extends EventEmitter {
    on(event: "query", listener: (packet: MdnsPacket, rinfo: { address: string; port: number }) => void): this;
    on(event: "response", listener: (packet: MdnsPacket, rinfo: { address: string; port: number }) => void): this;
    on(event: "error", listener: (err: Error) => void): this;
    respond(packet: MdnsPacket | MdnsAnswer[], cb?: () => void): void;
    query(packet: MdnsPacket | MdnsQuestion[], cb?: () => void): void;
    destroy(cb?: () => void): void;
  }

  export default function multicastDns(options?: MdnsOptions): MdnsInstance;
}
