import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { retryOnAbort, isTransientAbort } from '../../lib/supabaseHelpers';
import { getBrowserTimezone } from '../../lib/timezone';
import { checkDeviceTrust } from '../lib/deviceTrust';

export const BusinessAuthContext = createContext<any>(null);


export function BusinessAuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<any>(null);
  const [businessProfile, setBusinessProfile] = useState<any>(null);
  const [businessSettings, setBusinessSettings] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [teamMember, setTeamMember] = useState<any>(null);
  const [isTeamMember, setIsTeamMember] = useState(false);
  const [ownerUserId, setOwnerUserId] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [isSalesUser, setIsSalesUser] = useState(false);
  const [hasSalesAccount, setHasSalesAccount] = useState(false);
  const [authError, setAuthError] = useState(false);
  const isMountedRef = useRef(true);
  // Guard: prevents initUser from signing out during registration (race condition)
  const isRegisteringRef = useRef(false);
  // Guard: tracks the latest initUser call to discard stale results
  const initVersionRef = useRef(0);
  // Déconnexion volontaire en cours : seule celle-ci (ou la fin de la semaine) doit vider la session
  const manualLogoutRef = useRef(false);
  // Refs to avoid stale closures in visibility/token handlers
  const businessProfileRef = useRef<any>(null);
  const teamMemberRef = useRef<any>(null);

  const applyUserData = useCallback((version: number, data: {
    teamMember: any;
    isTeamMember: boolean;
    ownerUserId: string | null;
    businessProfile: any;
    businessSettings: any;
  }) => {
    // Only apply if this is still the latest call and component is mounted
    if (!isMountedRef.current || initVersionRef.current !== version) return;
    setTeamMember(data.teamMember);
    setIsTeamMember(data.isTeamMember);
    setOwnerUserId(data.ownerUserId);
    setBusinessProfile(data.businessProfile);
    setBusinessSettings(data.businessSettings);
    // Keep refs in sync for use in event handlers (avoids stale closures)
    businessProfileRef.current = data.businessProfile;
    teamMemberRef.current = data.teamMember;
  }, []);

  const initUser = useCallback(async (userId: string, opts?: { allowSignOut?: boolean }) => {
    const version = ++initVersionRef.current;
    const allowSignOut = opts?.allowSignOut === true;
    setAuthError(false);

    try {
      console.log('[BusinessAuth] initUser called for:', userId);
      // Fetch business_users AND Sales profile (with active org) in parallel.
      // retryOnAbort : rejoue les requêtes annulées (verrou d'auth multi-onglets / réseau)
      // pour ne PAS conclure à tort "pas de compte" → écran onboarding / déconnexion.
      const [profileRes, salesRes] = await Promise.all([
        retryOnAbort(() => supabase.from('business_users').select('*').eq('id', userId).maybeSingle()),
        retryOnAbort(() => supabase.from('profiles').select('id, business_owner_id, sales_access').eq('id', userId).maybeSingle()),
      ]);

      // Fetch team member scoped to active org (supports multi-org)
      const teamRes = await retryOnAbort(() => {
        let teamQuery = supabase.from('business_team_members').select('*').eq('user_id', userId);
        if (salesRes.data?.business_owner_id) {
          teamQuery = teamQuery.eq('business_owner_id', salesRes.data.business_owner_id);
        }
        return teamQuery.maybeSingle();
      });

      console.log('[BusinessAuth] profileRes:', profileRes.data, profileRes.error);
      console.log('[BusinessAuth] teamRes:', teamRes.data, teamRes.error);

      if (!isMountedRef.current || initVersionRef.current !== version) return;

      // Filet de sécurité : si les requêtes déterminantes ont échoué sur une erreur
      // transitoire (abort/réseau) sans aucune donnée, l'état est INDÉTERMINÉ.
      // On affiche "Erreur de connexion / Réessayer" au lieu de déconnecter ou de
      // rebasculer vers l'onboarding.
      // Toute erreur (pas seulement un abort) sans aucune donnée = état indéterminé : on ne déconnecte JAMAIS
      // sur une requête ratée (délai dépassé, 5xx, jeton en cours de renouvellement…).
      const inconclusive =
        !profileRes.data && !teamRes.data && !salesRes.data &&
        !!(profileRes.error || teamRes.error || salesRes.error ||
           isTransientAbort(profileRes.error) || isTransientAbort(teamRes.error) || isTransientAbort(salesRes.error));
      if (inconclusive) {
        console.warn('[BusinessAuth] init indéterminée (erreurs transitoires) — pas de déconnexion');
        if (isMountedRef.current) { setAuthError(true); setLoading(false); }
        return;
      }

      // Block Sales users: has a profiles row but NO business_users/team_members row
      const hasBusinessAccount = !!(profileRes.data || teamRes.data);
      if (salesRes.data && !hasBusinessAccount) {
        setIsSalesUser(true);
        if (isMountedRef.current) setLoading(false);
        return;
      }

      // Team member takes priority
      if (!teamRes.error && teamRes.data) {
        // Auto-fill Google avatar if missing
        if (!teamRes.data.avatar_url) {
          const { data: authData } = await supabase.auth.getUser();
          const googleAvatar = authData?.user?.user_metadata?.avatar_url || authData?.user?.user_metadata?.picture;
          if (googleAvatar) {
            await supabase.from('business_team_members').update({ avatar_url: googleAvatar }).eq('id', teamRes.data.id);
            teamRes.data.avatar_url = googleAvatar;
          }
        }

        const { data: ownerSettings } = await supabase
          .from('business_settings')
          .select('*')
          .eq('user_id', teamRes.data.business_owner_id)
          .single();

        // A raw `profiles` row is auto-created by the DB trigger for every signup,
        // including Business team-invite signups → its mere existence does NOT mean
        // the member owns a real CloseOS Sales space. Only members who joined the org
        // FROM Sales (Paramètres › Organisation › lien d'organisation) get their profile
        // linked via business_owner_id (see api/organization.ts executeJoin). Use that
        // linkage as the real "has Sales account" signal so the "Personnel" button
        // (which navigates to Sales) is hidden for Business-only team members.
        // sales_access = false : compte Business sans espace Sales (jamais de bouton « Personnel »).
        setHasSalesAccount(!!salesRes.data?.business_owner_id && salesRes.data?.sales_access !== false);
        applyUserData(version, {
          teamMember: teamRes.data,
          isTeamMember: true,
          ownerUserId: teamRes.data.business_owner_id,
          businessProfile: null,
          businessSettings: ownerSettings || null,
        });
        return;
      }

      // Not a team member — regular owner flow
      let profile = (!profileRes.error && profileRes.data) ? profileRes.data : null;

      // Auto-fill Google avatar for existing owners if missing
      if (profile && !profile.avatar_url) {
        const { data: authData } = await supabase.auth.getUser();
        const googleAvatar = authData?.user?.user_metadata?.avatar_url || authData?.user?.user_metadata?.picture;
        if (googleAvatar) {
          await supabase.from('business_users').update({ avatar_url: googleAvatar }).eq('id', profile.id);
          profile.avatar_url = googleAvatar;
        }
      }

      // No business_users row: user hasn't gone through checkout/registration
      if (!profile) {
        // Registration in progress — row will exist shortly, don't sign out
        if (isRegisteringRef.current) {
          if (isMountedRef.current) setLoading(false);
          return;
        }

        // Sales user trying to access Business
        if (salesRes.data) {
          setIsSalesUser(true);
          if (isMountedRef.current) setLoading(false);
          return;
        }

        // No profile at all: only force signOut on initial load / fresh sign-in
        // (prevents Google OAuth bypassing payment). Skip on token-refresh / re-init
        // so a transient RLS/network hiccup can't disconnect an already-valid session.
        if (allowSignOut) {
          console.log('[BusinessAuth] No business_users row found — user needs checkout');
          await supabase.auth.signOut();
          setUser(null);
          clearUserData();
        }
        if (isMountedRef.current) setLoading(false);
        return;
      }

      const { data: settings } = await supabase
        .from('business_settings')
        .select('*')
        .eq('user_id', userId)
        .single();

      applyUserData(version, {
        teamMember: null,
        isTeamMember: false,
        ownerUserId: null,
        businessProfile: profile,
        businessSettings: settings || null,
      });
    } catch (err) {
      console.error('Exception in initUser:', err);
      if (isMountedRef.current) {
        setAuthError(true);
        setLoading(false);
      }
    }
  }, [applyUserData]);

  const clearUserData = useCallback(() => {
    initVersionRef.current++;
    setBusinessProfile(null);
    setBusinessSettings(null);
    setTeamMember(null);
    setIsTeamMember(false);
    setOwnerUserId(null);
    setNeedsVerification(false);
    setIsSalesUser(false);
    setHasSalesAccount(false);
    setAuthError(false);
    businessProfileRef.current = null;
    teamMemberRef.current = null;
  }, []);

  // Code de vérification : une fois par semaine (jusqu'au dimanche 00:00, heure de Paris), robuste aux pannes réseau
  const checkDeviceVerified = useCallback((userId: string): Promise<boolean> => checkDeviceTrust(userId), []);

  useEffect(() => {
    isMountedRef.current = true;
    let initialSessionHandled = false;

    const safetyTimeout = setTimeout(() => {
      if (isMountedRef.current) setLoading(false);
    }, 5000);

    // IMPORTANT : supabase-js attend la fin de ce rappel avant de rendre son verrou d'auth.
    // Faire des requêtes Supabase (initUser, getSession) en l'attendant DANS le rappel bloque
    // toutes les requêtes suivantes : après une connexion, plus rien ne partait vers la base,
    // le profil restait vide et l'écran d'onboarding « propriétaire » s'affichait à tort
    // (équipiers compris), avec des erreurs de chargement partout. On sort donc du rappel
    // tout de suite et on fait le travail juste après (setTimeout 0), comme le recommande Supabase.
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => { setTimeout(() => { void onAuthChange(event, session) }, 0) }
    );
    async function onAuthChange(event: string, session: any) {
        if (!isMountedRef.current) return;

        // Skip INITIAL_SESSION — let getSession handle first load to avoid double-call
        if (!initialSessionHandled) return;

        const currentUser = session?.user ?? null;
        setUser(currentUser);

        if (currentUser) {
          // TOKEN_REFRESHED: session is still valid, only re-init if user data is missing
          if (event === 'TOKEN_REFRESHED') {
            if (!businessProfileRef.current && !teamMemberRef.current) {
              await initUser(currentUser.id);
            }
          } else {
            await initUser(currentUser.id);
          }
        } else {
          // SIGNED_OUT : avec plusieurs onglets, un renouvellement de jeton raté dans l'un peut émettre une fausse
          // déconnexion alors qu'un autre onglet vient de renouveler la session. On revérifie avant de vider l'état.
          if (!manualLogoutRef.current) {
            await new Promise((r) => setTimeout(r, 1500));
            const { data: again } = await supabase.auth.getSession().catch(() => ({ data: { session: null } } as any));
            if (again?.session?.user && isMountedRef.current) {
              console.warn('[BusinessAuth] fausse déconnexion évitée (session toujours valide)');
              setUser(again.session.user);
              return;
            }
          }
          manualLogoutRef.current = false;
          clearUserData();
        }
    }

    // Primary init: getSession
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (!isMountedRef.current) return;
      clearTimeout(safetyTimeout);
      initialSessionHandled = true;

      const currentUser = session?.user ?? null;
      setUser(currentUser);

      if (currentUser) {
        await initUser(currentUser.id, { allowSignOut: true });
        // Check device verification (skip for local dev account)
        const isLocalDev = currentUser.email === 'teka@closeos.local';
        const deviceOk = isLocalDev || await checkDeviceVerified(currentUser.id);
        if (isMountedRef.current) setNeedsVerification(!deviceOk);
      } else {
        clearUserData();
      }

      if (isMountedRef.current) setLoading(false);
    }).catch(() => {
      if (isMountedRef.current) {
        initialSessionHandled = true;
        clearTimeout(safetyTimeout);
        setLoading(false);
      }
    });

    // Tab-visibility handling is delegated to Supabase:
    //   - src/lib/supabase.ts pauses/resumes startAutoRefresh on visibilitychange
    //   - onAuthStateChange above fires TOKEN_REFRESHED / SIGNED_OUT as needed
    // A manual visibility handler here created a race condition that falsely
    // disconnected users when getSession() returned null mid-refresh.

    return () => {
      isMountedRef.current = false;
      clearTimeout(safetyTimeout);
      subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback((credentials: any) => supabase.auth.signInWithPassword(credentials), []);

  const register = useCallback(async (credentials: { email: string; password: string; full_name: string }) => {
    isRegisteringRef.current = true;
    try {
      const { data, error } = await supabase.auth.signUp({
        email: credentials.email,
        password: credentials.password,
        options: {
          data: { full_name: credentials.full_name }
        }
      });

      if (error) return { data, error };

      if (data.user) {
        const { error: insertError } = await supabase
          .from('business_users')
          .insert({
            id: data.user.id,
            full_name: credentials.full_name,
            email: credentials.email,
          });

        if (insertError) {
          console.error('Error inserting business_users:', insertError);
        }

        // Rangement dans les listes Brevo (générale + Business + Sign). Fire & forget.
        fetch('/api/business?action=brevo-signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: credentials.email, name: credentials.full_name }),
        }).catch(() => {});

        // Row exists now — initialize properly (fresh sign-up allows signOut on missing row)
        await initUser(data.user.id, { allowSignOut: true });
      }

      return { data, error: null };
    } finally {
      isRegisteringRef.current = false;
    }
  }, [initUser]);

  const loginWithGoogle = useCallback(() => {
    return supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/business/dashboard`,
        queryParams: {
          access_type: 'offline',
          prompt: 'consent',
        },
      }
    });
  }, []);

  const updateBusinessProfile = useCallback(async (updates: any) => {
    if (!user) return { error: new Error('Not authenticated') };

    const { error } = await supabase
      .from('business_users')
      .upsert({ id: user.id, email: user.email, ...updates }, { onConflict: 'id' });

    if (!error) {
      await initUser(user.id);
    }

    return { error };
  }, [user, initUser]);

  const updateBusinessSettings = useCallback(async (updates: any) => {
    if (!user) return { error: new Error('Not authenticated') };

    // Always upsert to handle both existing and new rows
    const { error } = await supabase
      .from('business_settings')
      .upsert({
        user_id: user.id,
        ...updates,
      }, { onConflict: 'user_id' });

    if (error) {
      console.error('Settings upsert failed:', error.message);
      return { error };
    }

    // Refresh settings in state
    await initUser(user.id);
    return { error: null };
  }, [user, initUser]);

  // ─── Online presence tracking for team members ───
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const currentTeamMemberIdRef = useRef<string | null>(null);

  const setOnlineStatus = useCallback(async (teamMemberId: string, online: boolean) => {
    await supabase
      .from('business_team_members')
      .update({ is_online: online, last_heartbeat_at: new Date().toISOString() })
      .eq('id', teamMemberId);
  }, []);

  const logConnectionEvent = useCallback(async (teamMemberId: string, businessOwnerId: string, eventType: 'connect' | 'disconnect') => {
    await supabase.from('business_connection_log').insert({
      team_member_id: teamMemberId,
      business_owner_id: businessOwnerId,
      event_type: eventType,
    });
  }, []);

  const startPresence = useCallback((teamMemberId: string, businessOwnerId: string) => {
    currentTeamMemberIdRef.current = teamMemberId;
    // Set online + log connect
    setOnlineStatus(teamMemberId, true);
    logConnectionEvent(teamMemberId, businessOwnerId, 'connect');

    // Heartbeat every 60s
    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    heartbeatRef.current = setInterval(() => {
      setOnlineStatus(teamMemberId, true);
    }, 60000);

    // beforeunload + visibilitychange handlers for reliable disconnect
    const handleDisconnect = () => {
      // Use sendBeacon to our API route — works reliably on page close
      const payload = JSON.stringify({ team_member_id: teamMemberId, business_owner_id: businessOwnerId, action: 'disconnect' });
      navigator.sendBeacon?.('/api/presence', new Blob([payload], { type: 'application/json' }));
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleDisconnect();
      } else if (document.visibilityState === 'visible') {
        // User came back — re-establish presence
        setOnlineStatus(teamMemberId, true);
        logConnectionEvent(teamMemberId, businessOwnerId, 'connect');
      }
    };
    window.addEventListener('beforeunload', handleDisconnect);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    // Store cleanup refs
    (window as any).__closeos_unload_handler = handleDisconnect;
    (window as any).__closeos_visibility_handler = handleVisibilityChange;
  }, [setOnlineStatus, logConnectionEvent]);

  const stopPresence = useCallback(async () => {
    if (heartbeatRef.current) {
      clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
    const unloadHandler = (window as any).__closeos_unload_handler;
    if (unloadHandler) {
      window.removeEventListener('beforeunload', unloadHandler);
      delete (window as any).__closeos_unload_handler;
    }
    const visHandler = (window as any).__closeos_visibility_handler;
    if (visHandler) {
      document.removeEventListener('visibilitychange', visHandler);
      delete (window as any).__closeos_visibility_handler;
    }
  }, []);

  // Start presence when team member is detected
  useEffect(() => {
    if (isTeamMember && teamMember?.id && teamMember?.business_owner_id) {
      startPresence(teamMember.id, teamMember.business_owner_id);
    }
    return () => { stopPresence(); };
  }, [isTeamMember, teamMember?.id]);

  const logout = useCallback(async () => {
    // Set offline before signing out
    if (currentTeamMemberIdRef.current && teamMember?.business_owner_id) {
      await setOnlineStatus(currentTeamMemberIdRef.current, false);
      await logConnectionEvent(currentTeamMemberIdRef.current, teamMember.business_owner_id, 'disconnect');
      currentTeamMemberIdRef.current = null;
    }
    await stopPresence();
    manualLogoutRef.current = true;
    setUser(null);
    clearUserData();
    await supabase.auth.signOut();
  }, [clearUserData, teamMember?.business_owner_id, setOnlineStatus, logConnectionEvent, stopPresence]);

  // Resolved timezone: team member tz > owner profile tz > browser tz
  const userTimezone = useMemo(() => {
    if (isTeamMember && teamMember?.timezone) return teamMember.timezone
    if (businessProfile?.timezone) return businessProfile.timezone
    return getBrowserTimezone()
  }, [isTeamMember, teamMember?.timezone, businessProfile?.timezone])

  const isSolo = useMemo(() => {
    const plan = businessSettings?.subscription_plan
    return !plan || plan === 'solo'
  }, [businessSettings?.subscription_plan])

  const hasAcquisition = useMemo(() => {
    const plan = businessSettings?.subscription_plan
    return !plan || plan === 'solo' || plan === 'business_acquisition' || plan === 'enterprise'
  }, [businessSettings?.subscription_plan])

  // API & outbound webhooks are gated. Available on every plan EXCEPT 'business'.
  // (no plan / trial → permissive; same gate as hasAcquisition today, kept separate
  // semantically so it can diverge later)
  const hasApiAccess = useMemo(() => {
    const plan = businessSettings?.subscription_plan
    return !plan || plan === 'solo' || plan === 'business_acquisition' || plan === 'enterprise'
  }, [businessSettings?.subscription_plan])

  const isLifetimeFree = useMemo(() => {
    return !!businessProfile?.is_lifetime_free
  }, [businessProfile?.is_lifetime_free])

  const isTrialActive = useMemo(() => {
    if (!businessProfile?.trial_ends_at) return false
    return new Date(businessProfile.trial_ends_at) > new Date()
  }, [businessProfile?.trial_ends_at])

  const isSubscribed = useMemo(() => {
    return !!businessProfile?.stripe_customer_id
  }, [businessProfile?.stripe_customer_id])

  return (
    <BusinessAuthContext.Provider value={{
      isAuthenticated: !!user,
      user,
      businessProfile,
      businessSettings,
      hasOnboarded: isTeamMember ? !!teamMember?.has_onboarded : (businessProfile?.has_onboarded ?? false),
      loading,
      login,
      register,
      loginWithGoogle,
      updateBusinessProfile,
      updateBusinessSettings,
      logout,
      teamMember,
      isTeamMember,
      isSolo,
      hasAcquisition,
      hasApiAccess,
      isLifetimeFree,
      isTrialActive,
      isSubscribed,
      ownerUserId,
      userTimezone,
      needsVerification,
      setNeedsVerification,
      isSalesUser,
      hasSalesAccount,
      authError,
      refreshProfile: async () => {
        if (user) {
          await initUser(user.id);
        }
      }
    }}>
      {children}
    </BusinessAuthContext.Provider>
  );
}

export function useBusinessAuth() {
  const context = useContext(BusinessAuthContext);
  if (!context) throw new Error('useBusinessAuth must be used within BusinessAuthProvider');
  return context;
}
