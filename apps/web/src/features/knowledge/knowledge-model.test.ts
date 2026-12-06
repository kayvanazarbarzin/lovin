import { describe, expect, it } from 'vitest';
import { hasPending, mediaTypeOf, uploadQuery, type KnowledgeDocument } from './knowledge-model.ts';

describe('knowledge upload', () => {
  it('sends the API’s media type for accepted files and refuses others', () => {
    expect(mediaTypeOf('راهنما.MD')).toBe('text/markdown');
    expect(mediaTypeOf('policy.docx')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(mediaTypeOf('report.pdf')).toBe('application/pdf');
    expect(mediaTypeOf('photo.png')).toBeNull();
    expect(mediaTypeOf('README')).toBeNull();
  });

  it('puts title, classification and scope in the query; team ids only for a team scope', () => {
    const base = {
      title: ' سیاست بازگشت ',
      classification: 'internal' as const,
      teamIds: ['t1', 't2'],
    };
    expect(new URLSearchParams(uploadQuery({ ...base, acl: 'tenant' })).get('acl_ids')).toBeNull();
    const team = new URLSearchParams(uploadQuery({ ...base, acl: 'team' }));
    expect(Object.fromEntries(team)).toEqual({
      title: 'سیاست بازگشت',
      classification: 'internal',
      acl_type: 'team',
      acl_ids: 't1,t2',
    });
  });

  it('keeps refreshing while a document is pending', () => {
    const document = { status: 'indexed' } as KnowledgeDocument;
    expect(hasPending([document])).toBe(false);
    expect(hasPending([document, { ...document, status: 'pending' }])).toBe(true);
  });
});
