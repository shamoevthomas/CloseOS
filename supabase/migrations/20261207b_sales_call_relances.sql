-- ─── Relances d'appel (CloseOS Sales) — même principe que Business (20261201) ───
--
-- prospects.first_contact_channel = 'call' : premier contact par appel (bouton
-- « Faire mon appel de setting ») → le prospect suit la séquence de relances d'appel.
-- contacted_reminders.kind : 'message' (séquence existante) ou 'call'.

ALTER TABLE prospects ADD COLUMN IF NOT EXISTS first_contact_channel text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prospects_first_contact_channel_check') THEN
    ALTER TABLE prospects
      ADD CONSTRAINT prospects_first_contact_channel_check
      CHECK (first_contact_channel IS NULL OR first_contact_channel IN ('written', 'voice', 'email', 'call'));
  END IF;
END $$;

ALTER TABLE contacted_reminders ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'message';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacted_reminders_kind_check') THEN
    ALTER TABLE contacted_reminders
      ADD CONSTRAINT contacted_reminders_kind_check CHECK (kind IN ('message', 'call'));
  END IF;
END $$;
