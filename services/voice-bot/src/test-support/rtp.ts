// Test support: caller audio for SIPp's `play_pcap_audio` — 8 kHz PCM as G.711 µ-law RTP packets
// (20 ms each) in a pcap file — and a SIPp caller scenario for the bot extension.

/** G.711 µ-law of one 16-bit sample. */
function mulaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  let magnitude = Math.min(Math.abs(sample), 32_635) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (magnitude & mask) === 0 && exponent > 0; mask >>= 1) exponent -= 1;
  const mantissa = (magnitude >> (exponent + 3)) & 0x0f;
  magnitude = sign | (exponent << 4) | mantissa;
  return ~magnitude & 0xff;
}

function ipv4Checksum(header: Buffer): number {
  let sum = 0;
  for (let offset = 0; offset < header.length; offset += 2) sum += header.readUInt16BE(offset);
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >> 16);
  return ~sum & 0xffff;
}

/** One Ethernet/IPv4/UDP/RTP packet carrying 160 µ-law bytes. */
function packet(payload: Buffer, sequence: number): Buffer {
  const rtp = Buffer.alloc(12);
  rtp[0] = 0x80; // RTP version 2
  rtp[1] = 0; // PCMU
  rtp.writeUInt16BE(sequence & 0xffff, 2);
  rtp.writeUInt32BE(sequence * 160, 4);
  rtp.writeUInt32BE(0x1a2b3c4d, 8);
  const udp = Buffer.alloc(8);
  udp.writeUInt16BE(6000, 0);
  udp.writeUInt16BE(6000, 2);
  udp.writeUInt16BE(8 + rtp.length + payload.length, 4);
  const ip = Buffer.alloc(20);
  ip[0] = 0x45;
  ip.writeUInt16BE(20 + udp.readUInt16BE(4), 2);
  ip[8] = 64;
  ip[9] = 17; // UDP
  Buffer.from([10, 0, 0, 1, 10, 0, 0, 2]).copy(ip, 12);
  ip.writeUInt16BE(ipv4Checksum(ip), 10);
  const ethernet = Buffer.alloc(14);
  ethernet.writeUInt16BE(0x0800, 12);
  return Buffer.concat([ethernet, ip, udp, rtp, payload]);
}

/** A pcap file of the 8 kHz PCM16 audio as one RTP stream, a packet every 20 ms. */
export function pcapOf(pcm: Buffer): Buffer {
  const header = Buffer.alloc(24);
  header.writeUInt32LE(0xa1b2c3d4, 0);
  header.writeUInt16LE(2, 4);
  header.writeUInt16LE(4, 6);
  header.writeUInt32LE(65_535, 16);
  header.writeUInt32LE(1, 20); // Ethernet
  const parts: Buffer[] = [header];
  for (let sequence = 0; sequence * 320 < pcm.length; sequence += 1) {
    const payload = Buffer.alloc(160, 0xff); // µ-law silence pads the last packet
    for (let index = 0; index < 160 && sequence * 320 + index * 2 + 1 < pcm.length; index += 1) {
      payload[index] = mulaw(pcm.readInt16LE(sequence * 320 + index * 2));
    }
    const data = packet(payload, sequence);
    const record = Buffer.alloc(16);
    record.writeUInt32LE(Math.floor(sequence / 50), 0);
    record.writeUInt32LE((sequence % 50) * 20_000, 4);
    record.writeUInt32LE(data.length, 8);
    record.writeUInt32LE(data.length, 12);
    parts.push(record, data);
  }
  return Buffer.concat(parts);
}

/** `ms` of a 440 Hz tone at 8 kHz (a stand-in voice when no model is involved). */
export function tone(ms: number, level = 8_000): Buffer {
  const pcm = Buffer.alloc((ms / 1000) * 8000 * 2);
  for (let index = 0; index < pcm.length / 2; index += 1) {
    pcm.writeInt16LE(Math.round(level * Math.sin((2 * Math.PI * 440 * index) / 8000)), index * 2);
  }
  return pcm;
}

export type CallerStep = { pauseMs: number } | { play: string } | { dtmf: string };

const STEP_XML = {
  pause: (ms: number) => `<pause milliseconds="${ms}"/>`,
  play: (file: string) => `<nop><action><exec play_pcap_audio="${file}"/></action></nop>`,
  dtmf: (digit: string, cseq: number) => `<send retrans="500"><![CDATA[
INFO sip:[service]@[remote_ip]:[remote_port] SIP/2.0
Via: SIP/2.0/[transport] [local_ip]:[local_port];branch=[branch]
From: "Caller" <sip:09121234567@[local_ip]:[local_port]>;tag=[pid]SIPpTag00[call_number]
To: <sip:[service]@[remote_ip]:[remote_port]>[peer_tag_param]
Call-ID: [call_id]
CSeq: ${cseq} INFO
Contact: sip:09121234567@[local_ip]:[local_port]
Max-Forwards: 70
Content-Type: application/dtmf-relay
Content-Length: [len]

Signal=${digit}
Duration=160
]]></send><recv response="200"/>`,
};

/** A caller on the bot extension: INVITE (PCMU), the steps, then wait for the PBX's BYE. */
export function callerScenario(steps: CallerStep[]): string {
  let cseq = 1;
  const body = steps
    .map((step) => {
      if ('pauseMs' in step) return STEP_XML.pause(step.pauseMs);
      if ('play' in step) return STEP_XML.play(step.play);
      cseq += 1;
      return STEP_XML.dtmf(step.dtmf, cseq);
    })
    .join('\n');
  return SCENARIO.replace('<!-- steps -->', body);
}

const SCENARIO = `<?xml version="1.0" encoding="ISO-8859-1" ?>
<!DOCTYPE scenario SYSTEM "sipp.dtd">
<scenario name="lavin voice bot caller">
<send retrans="500"><![CDATA[
INVITE sip:[service]@[remote_ip]:[remote_port] SIP/2.0
Via: SIP/2.0/[transport] [local_ip]:[local_port];branch=[branch]
From: "Caller" <sip:09121234567@[local_ip]:[local_port]>;tag=[pid]SIPpTag00[call_number]
To: <sip:[service]@[remote_ip]:[remote_port]>
Call-ID: [call_id]
CSeq: 1 INVITE
Contact: sip:09121234567@[local_ip]:[local_port]
Max-Forwards: 70
Content-Type: application/sdp
Content-Length: [len]

v=0
o=user1 53655765 2353687637 IN IP[local_ip_type] [local_ip]
s=-
c=IN IP[media_ip_type] [media_ip]
t=0 0
m=audio [media_port] RTP/AVP 0
a=rtpmap:0 PCMU/8000
]]></send>
<recv response="100" optional="true"/>
<recv response="180" optional="true"/>
<recv response="200" rtd="true"/>
<send><![CDATA[
ACK sip:[service]@[remote_ip]:[remote_port] SIP/2.0
Via: SIP/2.0/[transport] [local_ip]:[local_port];branch=[branch]
From: "Caller" <sip:09121234567@[local_ip]:[local_port]>;tag=[pid]SIPpTag00[call_number]
To: <sip:[service]@[remote_ip]:[remote_port]>[peer_tag_param]
Call-ID: [call_id]
CSeq: 1 ACK
Contact: sip:09121234567@[local_ip]:[local_port]
Max-Forwards: 70
Content-Length: 0
]]></send>
<!-- steps -->
<recv request="BYE"/>
<send><![CDATA[
SIP/2.0 200 OK
[last_Via:]
[last_From:]
[last_To:]
[last_Call-ID:]
[last_CSeq:]
Content-Length: 0
]]></send>
</scenario>
`;
