-- T-526 (E17 P1, room policy without recording): besides the organiser, chosen user invitees
-- moderate the room (their Jitsi token carries the moderator role); invited customers never do.
-- A meeting keeps the guest-lobby rule of the policy it was created under (`meet.guest_lobby`).
ALTER TABLE meet.invitee ADD COLUMN moderator boolean NOT NULL DEFAULT false;
ALTER TABLE meet.invitee ADD CONSTRAINT invitee_moderator_is_user CHECK (NOT moderator OR kind = 'user');

ALTER TABLE meet.meeting ADD COLUMN guest_lobby boolean NOT NULL DEFAULT false;
