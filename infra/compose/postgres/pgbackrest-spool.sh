#!/bin/sh
# PostgreSQL's archive_command (T-413): `sh /etc/lavin/pgbackrest-spool.sh %p %f`. While the backup
# agent has backups on (marker `.enabled`), each finished WAL segment is copied into the spool in
# the socket volume the agent shares, and the agent pushes it into its encrypted pgBackRest
# repository: the backup key never enters this container. The copy is renamed into place, so the
# agent never sees half a segment; a failed copy exits non-zero and PostgreSQL keeps the segment
# and retries. Without the marker the segment is not kept (as without archiving). The file name
# must keep the word `pgbackrest`: pgBackRest refuses a backup when archive_command lacks it.
spool=/var/run/postgresql/wal-spool
[ -f "$spool/.enabled" ] || exit 0
cp "$1" "$spool/$2.part" && mv -f "$spool/$2.part" "$spool/$2"
