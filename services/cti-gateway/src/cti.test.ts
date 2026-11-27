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
});
