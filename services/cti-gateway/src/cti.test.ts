import { describe, expect, it } from 'vitest';
import { e164, formatAction, parseMessages, toCallEvent } from './index.ts';

describe('AMI protocol', () => {
  it('splits complete messages and keeps the partial rest', () => {
    const input =
      'Response: Success\r\nActionID: 1\r\n\r\nEvent: Newchannel\r\nUniqueid: 17.1\r\nLinkedid: 17.1\r\n\r\nEvent: Hang';
    const { messages, rest } = parseMessages(input);
    expect(messages).toEqual([
      { Response: 'Success', ActionID: '1' },
      { Event: 'Newchannel', Uniqueid: '17.1', Linkedid: '17.1' },
    ]);
    expect(rest).toBe('Event: Hang');
  });

  it('refuses header injection in actions', () => {
    expect(formatAction({ Action: 'Ping' })).toBe('Action: Ping\r\n\r\n');
    expect(() => formatAction({ Action: 'Ping\r\nAction: Originate' })).toThrow(/line break/);
  });
});

describe('call normalization', () => {
  it.each([
    ['09121234567', '+989121234567'],
    ['00989121234567', '+989121234567'],
    ['+44 20 7946 0958', '+442079460958'],
    ['021-88776655', '+982188776655'],
    ['sipp', null],
    ['101', null],
  ])('E.164 %s → %s', (raw, expected) => {
    expect(e164(raw)).toBe(expected);
  });

  it('maps channel, answer and hangup events with the PBX timestamp', () => {
    const base = {
      Uniqueid: '1732700000.4',
      Linkedid: '1732700000.4',
      Timestamp: '1732700000.250000',
    };
    expect(
      toCallEvent({
        ...base,
        Event: 'Newchannel',
        CallerIDNum: '09121234567',
        Exten: '1000',
        Context: 'from-trunk',
        ChannelStateDesc: 'Ring',
      }),
    ).toMatchObject({
      kind: 'channel',
      channel: {
        callerNumber: '+989121234567',
        exten: '1000',
        up: false,
        at: new Date(1732700000250),
      },
    });
    expect(toCallEvent({ ...base, Event: 'Newstate', ChannelStateDesc: 'Up' })?.kind).toBe(
      'answered',
    );
    expect(toCallEvent({ ...base, Event: 'Newstate', ChannelStateDesc: 'Ringing' })).toBeNull();
    expect(toCallEvent({ ...base, Event: 'Hangup' })?.kind).toBe('hangup');
    expect(toCallEvent({ Event: 'Hangup' })).toBeNull();
  });

  it('maps the queue a caller joins (complaint flag, T-217)', () => {
    const base = { Uniqueid: '17.0', Linkedid: '17.0', Event: 'QueueCallerJoin' };
    expect(toCallEvent({ ...base, Queue: 'complaints' })).toEqual({
      kind: 'queued',
      linkedid: '17.0',
      queue: 'complaints',
    });
    expect(toCallEvent(base)).toBeNull();
  });
});

describe('transfer and missed-call facts', () => {
  const caller = { Uniqueid: '17.0', Linkedid: '17.0', Timestamp: '1732700000.5' };
  const at = new Date(1732700000500);

  it('DialBegin names the dialed leg; DialEnd closes it with its outcome', () => {
    const dial = { ...caller, DestUniqueid: '17.3', DestChannel: 'PJSIP/101-00000001' };
    expect(toCallEvent({ ...dial, Event: 'DialBegin', DialString: '101' })).toEqual({
      kind: 'dial',
      uniqueid: '17.3',
      linkedid: '17.0',
      extension: '101',
      at,
    });
    expect(
      toCallEvent({ ...dial, Event: 'DialBegin', DialString: 'PJSIP/102@agents' }),
    ).toMatchObject({
      extension: '102',
    });
    const end = (DialStatus: string) => toCallEvent({ ...dial, Event: 'DialEnd', DialStatus });
    expect(end('ANSWER')).toMatchObject({
      kind: 'dialEnd',
      uniqueid: '17.3',
      disposition: 'answered',
    });
    expect(end('NOANSWER')).toMatchObject({ disposition: 'missed' });
    expect(end('CANCEL')).toMatchObject({ disposition: 'missed' });
    expect(end('BUSY')).toMatchObject({ disposition: 'busy' });
    expect(end('CHANUNAVAIL')).toMatchObject({ disposition: 'failed' });
    expect(end('RINGING')).toBeNull();
  });

  it('BridgeEnter marks a talking leg; CEL LINKEDID_END ends the call', () => {
    expect(toCallEvent({ ...caller, Event: 'BridgeEnter' })).toMatchObject({ kind: 'bridged' });
    expect(
      toCallEvent({
        Event: 'CEL',
        EventName: 'LINKEDID_END',
        UniqueID: '17.13',
        LinkedID: '17.0',
        Timestamp: '1732700000.5',
      }),
    ).toEqual({ kind: 'callEnd', linkedid: '17.0', at });
    expect(toCallEvent({ Event: 'CEL', EventName: 'HANGUP', LinkedID: '17.0' })).toBeNull();
    expect(toCallEvent({ ...caller, Event: 'Cdr' })).toBeNull();
  });
});
