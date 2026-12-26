'use client';
// User picker (T-346): search the tenant's profiles (the API applies the caller's `iam.user.read`
// scope) and choose one, e.g. for a CTI extension.
import { Button } from '@lavin/ui';
import { useEffect, useId, useState } from 'react';
import { searchUsers } from '../../app/(app)/admin/users/actions.ts';
import { answerOr } from '../../lib/settled.ts';
import { useT } from '../shell/LocaleProvider.tsx';
import type { UserSummary } from './model.ts';

function useMatches(query: string) {
  const [matches, setMatches] = useState<UserSummary[] | null>(null);
  useEffect(() => {
    if (query.trim().length < 2) {
      setMatches(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      void answerOr(searchUsers(query), () => null).then((found) => {
        if (current) setMatches(found);
      });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);
  return matches;
}

function Matches(props: { matches: UserSummary[]; onPick: (user: UserSummary) => void }) {
  const t = useT();
  if (props.matches.length === 0)
    return <p className="text-sm text-muted">{t('users.picker.none')}</p>;
  return (
    <ul className="flex flex-col gap-1">
      {props.matches.map((user) => (
        <li key={user.id}>
          <Button
            size="sm"
            variant="secondary"
            aria-label={t('users.picker.choose', { name: user.display_name })}
            onClick={() => props.onPick(user)}
          >
            <bdi>{user.display_name}</bdi> · <bdi dir="ltr">{user.username}</bdi>
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function UserPicker({ onPick }: { onPick: (user: UserSummary) => void }) {
  const t = useT();
  const id = useId();
  const [query, setQuery] = useState('');
  const matches = useMatches(query);
  const pick = (user: UserSummary) => {
    onPick(user);
    setQuery('');
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {t('users.picker.label')}
      </label>
      <input
        id={id}
        type="search"
        autoComplete="off"
        className="h-10 rounded-control border border-line px-3 text-sm"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {matches === null ? null : <Matches matches={matches} onPick={pick} />}
    </div>
  );
}
