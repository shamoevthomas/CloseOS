-- ─── Séparation Sales / Business : vrai marqueur « accès Sales » ───
--
-- Le trigger handle_new_user crée une ligne `profiles` pour CHAQUE compte, y compris les
-- comptes Business (owner au checkout, équipier invité). L'application bloquait l'accès à
-- Sales avec « compte Business sans profil Sales » : condition jamais vraie, donc tout
-- compte Business entrait dans Sales (essai 10 jours, onboarding…).
--
-- profiles.sales_access = false : compte Business sans espace Sales. L'application
-- (AuthContext / ProtectedRoute) refuse alors l'accès à Sales.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS sales_access boolean NOT NULL DEFAULT true;

-- Un compte garde Sales s'il y a une vraie trace d'usage : abonnement, client Stripe,
-- fondateur, ou des prospects.
CREATE OR REPLACE FUNCTION public.profile_has_sales_usage(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.id = p_user
      AND (p.subscription_status IN ('active', 'trialing', 'past_due', 'unpaid')
           OR p.stripe_customer_id IS NOT NULL
           OR COALESCE(p.is_founder, false)
           OR p.plan IS NOT NULL)
  ) OR EXISTS (SELECT 1 FROM prospects pr WHERE pr.user_id = p_user);
$$;

-- À la création d'un compte Business (owner ou équipier) : pas d'accès Sales, sauf vraie
-- trace d'usage. Le parcours « rejoindre une organisation depuis Sales »
-- (api/organization.ts executeJoin) remet explicitement sales_access = true juste après.
CREATE OR REPLACE FUNCTION public.mark_business_only_profile() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_user uuid;
BEGIN
  IF TG_TABLE_NAME = 'business_users' THEN v_user := NEW.id; ELSE v_user := NEW.user_id; END IF;
  IF v_user IS NOT NULL AND NOT public.profile_has_sales_usage(v_user) THEN
    -- Autorise ce changement précis face au garde-fou protect_sales_access (transaction en cours).
    PERFORM set_config('closeos.allow_sales_access', '1', true);
    UPDATE profiles SET sales_access = false WHERE id = v_user AND sales_access;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_business_user_marks_profile ON business_users;
CREATE TRIGGER trg_business_user_marks_profile
  AFTER INSERT ON business_users
  FOR EACH ROW EXECUTE FUNCTION public.mark_business_only_profile();

DROP TRIGGER IF EXISTS trg_business_member_marks_profile ON business_team_members;
CREATE TRIGGER trg_business_member_marks_profile
  AFTER INSERT OR UPDATE OF user_id ON business_team_members
  FOR EACH ROW EXECUTE FUNCTION public.mark_business_only_profile();

-- Rattrapage : comptes Business existants sans vraie trace d'usage Sales.
-- On retire aussi le rattachement « organisation » posé depuis Sales, sinon Business
-- continuerait d'afficher le bouton « Personnel » qui renvoie vers Sales.
UPDATE profiles p
SET sales_access = false, business_member_id = NULL, business_owner_id = NULL
WHERE (p.id IN (SELECT id FROM business_users)
       OR p.id IN (SELECT user_id FROM business_team_members WHERE user_id IS NOT NULL))
  AND NOT public.profile_has_sales_usage(p.id);

-- L'utilisateur ne peut pas se rendre lui-même l'accès Sales depuis le navigateur.
CREATE OR REPLACE FUNCTION public.protect_sales_access() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.sales_access IS DISTINCT FROM OLD.sales_access
     AND auth.role() IN ('authenticated', 'anon')
     AND COALESCE(current_setting('closeos.allow_sales_access', true), '') <> '1' THEN
    NEW.sales_access := OLD.sales_access;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_sales_access ON profiles;
CREATE TRIGGER trg_protect_sales_access
  BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_sales_access();

-- Fonctions internes : pas d'appel direct depuis le navigateur.
REVOKE ALL ON FUNCTION public.profile_has_sales_usage(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_business_only_profile() FROM PUBLIC, anon, authenticated;
