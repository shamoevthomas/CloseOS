-- ─── Relances d'appel (CloseOS Business) ───
--
-- 1) Nouveau canal « call » : le prospect a été joint (ou tenté) par téléphone.
--    first_contact_channel = 'call' bascule le prospect sur la séquence de
--    relances d'appel au lieu de la séquence de relances par message.
-- 2) Deux séquences de relances par owner : kind = 'message' (existante) ou 'call'.

ALTER TABLE business_prospects
  DROP CONSTRAINT IF EXISTS business_prospects_first_contact_channel_check;
ALTER TABLE business_prospects
  ADD CONSTRAINT business_prospects_first_contact_channel_check
  CHECK (first_contact_channel IS NULL OR first_contact_channel IN ('written', 'voice', 'email', 'call'));

ALTER TABLE business_contacted_reminders
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'message';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'business_contacted_reminders_kind_check'
  ) THEN
    ALTER TABLE business_contacted_reminders
      ADD CONSTRAINT business_contacted_reminders_kind_check CHECK (kind IN ('message', 'call'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_business_contacted_reminders_owner_kind
  ON business_contacted_reminders (business_owner_id, kind);

-- 3) Appel de setting décroché : le client passe le prospect en « Contacté » ET
--    « Répondu » dans la même requête. Le trigger d'entrée en « Contacté » remettait
--    responded_at à NULL : on garde désormais la réponse si la requête la pose elle-même.
CREATE OR REPLACE FUNCTION public.set_contacted_at() RETURNS trigger AS $$
DECLARE
  keep_response boolean;
BEGIN
  IF NEW.stage = 'contacted' THEN
    IF (TG_OP = 'INSERT' OR OLD.stage IS DISTINCT FROM 'contacted') THEN
      keep_response := NEW.responded_at IS NOT NULL
        AND (TG_OP = 'INSERT' OR NEW.responded_at IS DISTINCT FROM OLD.responded_at);
      -- Entrée (ou ré-entrée) dans le stage : boucle repartie de zéro.
      NEW.contacted_at := now();
      NEW.relance_step := 0;
      NEW.last_relance_at := NULL;
      NEW.relance_channels := '[]'::jsonb;
      IF NOT keep_response THEN
        NEW.responded_at := NULL;
        NEW.discussion_next_at := NULL;
        NEW.discussion_email_sent := false;
      END IF;
    ELSIF NEW.contacted_at IS NULL THEN
      -- Déjà en "Contacté" mais sans ancre : on la pose pour que les relances fonctionnent.
      NEW.contacted_at := COALESCE(NEW.last_contact, NEW.created_at, now());
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
