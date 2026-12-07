import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useEffect, useState, useCallback, lazy, Suspense } from 'react'

// Imports des Contextes
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { PrivacyProvider } from './contexts/PrivacyContext'
import { MeetingsProvider } from './contexts/MeetingsContext'
import { ProspectsProvider } from './contexts/ProspectsContext'
import { getLastProduct, signHomeUrl } from './lib/lastProduct'
import { OffersProvider } from './contexts/OffersContext'
import { InternalContactsProvider } from './contexts/InternalContactsContext'
import { CallsProvider } from './contexts/CallsContext'
import { MessagesProvider } from './contexts/MessagesContext'
import { Toaster } from 'react-hot-toast'
import { GoogleCalendarProvider } from './contexts/GoogleCalendarContext'
import { GcalProspectImporter } from './components/GcalProspectImporter'
import { UpgradeProvider } from './contexts/UpgradeContext'
import { OrganizationProvider } from './contexts/OrganizationContext'
import { LanguageProvider } from './contexts/LanguageContext'

// Imports des Composants
const SettingsModal = lazy(() => import('./components/settings/SettingsModal').then(m => ({ default: m.SettingsModal })))
import { OnboardingModal } from './components/OnboardingModal'
const OnboardingTutorial = lazy(() => import('./components/OnboardingTutorial').then(m => ({ default: m.OnboardingTutorial })))
const Layout = lazy(() => import('./layouts/Layout').then(m => ({ default: m.Layout })))
import { AgendaErrorBoundary } from './components/AgendaErrorBoundary'
import { LoadingScreen } from './components/LoadingScreen'
import { ErrorReportModal } from './components/ErrorReportModal'
import { ErrorReportTrigger } from './components/ErrorReportTrigger'
const CheckoutForm = lazy(() => import('./components/CheckoutForm').then(m => ({ default: m.CheckoutForm })))
// CheckoutStarter supprimé — un seul plan Pro maintenant
const Return = lazy(() => import('./components/Return').then(m => ({ default: m.Return })))

// Imports des Pages (public/landing) — lazy pour alléger l'entry (perf mobile)
const LandingPage = lazy(() => import('./pages/LandingPage').then(m => ({ default: m.LandingPage })))
const Login = lazy(() => import('./pages/Login'))
const Register = lazy(() => import('./pages/Register'))
const Legal = lazy(() => import('./pages/Legal').then(m => ({ default: m.Legal })))
const CGU = lazy(() => import('./pages/CGU').then(m => ({ default: m.CGU })))
const CGV = lazy(() => import('./pages/CGV').then(m => ({ default: m.CGV })))
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy').then(m => ({ default: m.PrivacyPolicy })))
const BusinessPolitiqueUtilisation = lazy(() => import('./pages/BusinessPolitiqueUtilisation').then(m => ({ default: m.BusinessPolitiqueUtilisation })))
import { FounderOnlyGuard } from './components/FounderOnlyGuard'
const NotFound = lazy(() => import('./pages/NotFound'))
const BusinessLanding = lazy(() => import('./pages/BusinessLanding').then(m => ({ default: m.BusinessLanding })))
const BusinessDocsAPI = lazy(() => import('./pages/BusinessDocsAPI'))
// Contenu editorial (glossaire, ressources, guides) — alimente par content/*.md
const CollectionHub = lazy(() => import('./pages/contenu/CollectionHub'))
const ContentEntryPage = lazy(() => import('./pages/contenu/ContentEntryPage'))
const ComparatifsHub = lazy(() => import('./pages/comparatifs/ComparatifsHub'))
// Notes de version publiques — pendant crawlable du pop-up "Quoi de neuf".
const Nouveautes = lazy(() => import('./pages/contenu/Nouveautes'))
const EcosystemChoice = lazy(() => import('./pages/EcosystemChoice').then(m => ({ default: m.EcosystemChoice })))
const CaptureForm = lazy(() => import('./pages/CaptureForm').then(m => ({ default: m.CaptureForm })))
const CRMCapture = lazy(() => import('./pages/CRMCapture'))
const PublicForm = lazy(() => import('./pages/PublicForm'))
const PublicBooking = lazy(() => import('./pages/PublicBooking').then(m => ({ default: m.PublicBooking })))
const OGPreview = lazy(() => import('./pages/OGPreview').then(m => ({ default: m.OGPreview })))
const AppointmentManage = lazy(() => import('./pages/AppointmentManage').then(m => ({ default: m.AppointmentManage })))
const BusinessAdminReferral = lazy(() => import('./pages/BusinessAdminReferral'))
const SalesAmbassadorAdmin = lazy(() => import('./pages/SalesAmbassadorAdmin'))
const SalesAmbassadorDashboard = lazy(() => import('./pages/SalesAmbassadorDashboard'))
const CRMLayout = lazy(() => import('./crm/layouts/CRMLayout').then(m => ({ default: m.CRMLayout })))
const CRMLogin = lazy(() => import('./crm/pages/CRMLogin'))
const CRMCheckout = lazy(() => import('./crm/pages/CRMCheckout'))
const CRMIntegrations = lazy(() => import('./crm/pages/CRMIntegrations'))
const CRMDashboard = lazy(() => import('./crm/pages/CRMDashboard'))
const CRMContacts = lazy(() => import('./crm/pages/CRMContacts'))
const CRMOffers = lazy(() => import('./crm/pages/CRMOffers'))
const CRMPipeline = lazy(() => import('./crm/pages/CRMPipeline'))
const CRMCampaigns = lazy(() => import('./crm/pages/CRMCampaigns'))
const CRMAcquisition = lazy(() => import('./crm/pages/CRMAcquisition'))

// Imports lazy (pages authentifiées — chargées à la demande)
const Dashboard = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })))
const Pipeline = lazy(() => import('./pages/Pipeline').then(m => ({ default: m.Pipeline })))
const Contacts = lazy(() => import('./pages/Contacts').then(m => ({ default: m.Contacts })))
const Offers = lazy(() => import('./pages/Offers').then(m => ({ default: m.Offers })))
const Agenda = lazy(() => import('./pages/Agenda').then(m => ({ default: m.Agenda })))
const CallsPage = lazy(() => import('./pages/CallsPage').then(m => ({ default: m.CallsPage })))
const CallDetails = lazy(() => import('./pages/CallDetails').then(m => ({ default: m.CallDetails })))
const TelephonyPage = lazy(() => import('./pages/TelephonyPage').then(m => ({ default: m.TelephonyPage })))
const AICoachPage = lazy(() => import('./pages/AICoachPage').then(m => ({ default: m.AICoachPage })))
const InvoicesPage = lazy(() => import('./pages/InvoicesPage').then(m => ({ default: m.InvoicesPage })))
const KPIPage = lazy(() => import('./pages/KPIPage').then(m => ({ default: m.KPIPage })))
const SetterKPIPage = lazy(() => import('./pages/SetterKPIPage').then(m => ({ default: m.SetterKPIPage })))
const RendezVous = lazy(() => import('./pages/RendezVous').then(m => ({ default: m.RendezVous })))
const MessagesPage = lazy(() => import('./pages/MessagesPage').then(m => ({ default: m.MessagesPage })))
const BookingSettings = lazy(() => import('./pages/BookingSettings').then(m => ({ default: m.BookingSettings })))
const CallRoom = lazy(() => import('./pages/CallRoom'))
const WelcomeFounder = lazy(() => import('./pages/WelcomeFounder').then(m => ({ default: m.WelcomeFounder })))
const ComingSoon = lazy(() => import('./pages/ComingSoon').then(m => ({ default: m.ComingSoon })))
const ConfirmEmailUpdate = lazy(() => import('./pages/ConfirmEmailUpdate'))
const SubscriptionRetention = lazy(() => import('./pages/SubscriptionRetention').then(m => ({ default: m.SubscriptionRetention })))
const SpectatorPage = lazy(() => import('./pages/SpectatorPage').then(m => ({ default: m.SpectatorPage })))
const RemindersPage = lazy(() => import('./pages/RemindersPage').then(m => ({ default: m.RemindersPage })))
const TrialExpiredModal = lazy(() => import('./pages/TrialExpired').then(m => ({ default: m.TrialExpiredModal })))

// SEO Pages (lazy)
const Tarifs = lazy(() => import('./pages/Tarifs'))
const FonctionnalitesHub = lazy(() => import('./pages/fonctionnalites/FonctionnalitesHub'))
const CrmCloser = lazy(() => import('./pages/fonctionnalites/CrmCloser'))
const AlternativeIclosed = lazy(() => import('./pages/comparatifs/AlternativeIclosed'))
const CloseosVsIclosed = lazy(() => import('./pages/comparatifs/CloseosVsIclosed'))
const SignLanding = lazy(() => import('./pages/SignLanding'))
const SignLogin = lazy(() => import('./pages/SignLogin'))
const SignLayout = lazy(() => import('./pages/SignLayout'))
const SignHome = lazy(() => import('./pages/SignHome'))
const SignContracts = lazy(() => import('./pages/SignContracts'))
const SignContacts = lazy(() => import('./pages/SignContacts'))
const SignContactDetail = lazy(() => import('./pages/SignContactDetail'))
const SignNewContract = lazy(() => import('./pages/SignNewContract'))
const SignProfile = lazy(() => import('./pages/SignProfile'))
const SignContractEditor = lazy(() => import('./pages/SignContractEditor'))
const SignPublic = lazy(() => import('./pages/SignPublic'))
import SignDocLoading from './components/SignDocLoading'
const SignVerify = lazy(() => import('./pages/SignVerify'))
const SignProtected = lazy(() => import('./components/SignProtected'))
const SignCheckout = lazy(() => import('./pages/SignCheckout'))
const SignTemplateDashboard = lazy(() => import('./pages/SignTemplateDashboard'))
const SignRepSpace = lazy(() => import('./pages/SignRepSpace'))
const SignCGV = lazy(() => import('./pages/SignCGV'))
const SignConfidentialite = lazy(() => import('./pages/SignConfidentialite'))
const SignSecurite = lazy(() => import('./pages/SignSecurite'))
const SignOwnerSign = lazy(() => import('./pages/SignOwnerSign'))
const SignMemberSpace = lazy(() => import('./pages/SignMemberSpace'))
const SignTeam = lazy(() => import('./pages/SignTeam'))
const SignJoin = lazy(() => import('./pages/SignJoin'))
const SignMemberProtected = lazy(() => import('./components/SignMemberProtected'))
import { SignLangProvider } from './contexts/SignLangContext'

// Business Module Imports
import { BusinessAuthProvider, useBusinessAuth } from './business/contexts/BusinessAuthContext'
import { BusinessProspectsProvider } from './business/contexts/BusinessProspectsContext'
import { BusinessGoogleCalendarProvider } from './business/contexts/BusinessGoogleCalendarContext'
import { BusinessChannelPromptProvider } from './business/contexts/BusinessChannelPromptContext'
// Espace Business : chargé à la demande (évite d'alourdir les pages publiques)
const BusinessLayout = lazy(() => import('./business/layouts/BusinessLayout').then(m => ({ default: m.BusinessLayout })))
const BusinessLogin = lazy(() => import('./business/pages/BusinessLogin'))
const BusinessInvitation = lazy(() => import('./business/pages/BusinessInvitation').then(m => ({ default: m.BusinessInvitation })))
const BusinessOnboardingModal = lazy(() => import('./business/components/BusinessOnboardingModal').then(m => ({ default: m.BusinessOnboardingModal })))
const BusinessWhatsNewModal = lazy(() => import('./business/components/BusinessWhatsNewModal').then(m => ({ default: m.BusinessWhatsNewModal })))
import { WhatsNewV5Modal } from './components/WhatsNewV5Modal'
import { BusinessLangWrapper } from './business/i18n/BusinessLangWrapper'

// Business lazy imports
const BusinessDashboard = lazy(() => import('./business/pages/BusinessDashboard').then(m => ({ default: m.BusinessDashboard })))
const BusinessCRM = lazy(() => import('./business/pages/BusinessCRM').then(m => ({ default: m.BusinessCRM })))
const BusinessTeam = lazy(() => import('./business/pages/BusinessTeam').then(m => ({ default: m.BusinessTeam })))
const BusinessCampaigns = lazy(() => import('./business/pages/BusinessCampaigns').then(m => ({ default: m.BusinessCampaigns })))
const BusinessForms = lazy(() => import('./business/pages/BusinessForms').then(m => ({ default: m.BusinessForms })))
const BusinessFormules = lazy(() => import('./business/pages/BusinessFormules').then(m => ({ default: m.BusinessFormules })))
const BusinessObjectives = lazy(() => import('./business/pages/BusinessObjectives').then(m => ({ default: m.BusinessObjectives })))
const BusinessAppointments = lazy(() => import('./business/pages/BusinessAppointments').then(m => ({ default: m.BusinessAppointments })))
const BusinessReminders = lazy(() => import('./business/pages/BusinessReminders').then(m => ({ default: m.BusinessReminders })))
const BusinessEmailing = lazy(() => import('./business/pages/BusinessEmailing').then(m => ({ default: m.BusinessEmailing })))
const BusinessAcquisition = lazy(() => import('./business/pages/BusinessAcquisition').then(m => ({ default: m.BusinessAcquisition })))
const BusinessReport = lazy(() => import('./business/pages/BusinessReport').then(m => ({ default: m.BusinessReport })))
const BusinessPipeline = lazy(() => import('./business/pages/BusinessPipeline').then(m => ({ default: m.BusinessPipeline })))
const BusinessOrganization = lazy(() => import('./business/pages/BusinessOrganization').then(m => ({ default: m.BusinessOrganization })))
const BusinessTest = lazy(() => import('./business/pages/BusinessTest'))
const CloserPipeline = lazy(() => import('./business/pages/CloserPipeline').then(m => ({ default: m.CloserPipeline })))
const CloserRendezVous = lazy(() => import('./business/pages/CloserRendezVous').then(m => ({ default: m.CloserRendezVous })))
const CloserDisponibilite = lazy(() => import('./business/pages/CloserDisponibilite').then(m => ({ default: m.CloserDisponibilite })))
const CloserKPI = lazy(() => import('./business/pages/CloserKPI').then(m => ({ default: m.CloserKPI })))
const SetterKPI = lazy(() => import('./business/pages/SetterKPI').then(m => ({ default: m.SetterKPI })))
const CloserAppels = lazy(() => import('./business/pages/CloserAppels').then(m => ({ default: m.CloserAppels })))
const CloserObjectifs = lazy(() => import('./business/pages/CloserObjectifs').then(m => ({ default: m.CloserObjectifs })))
const CloserCallDetails = lazy(() => import('./business/pages/CloserCallDetails').then(m => ({ default: m.CloserCallDetails })))
const SetterCallDetails = lazy(() => import('./business/pages/SetterCallDetails').then(m => ({ default: m.SetterCallDetails })))
const CloserCallRoom = lazy(() => import('./business/pages/CloserCallRoom').then(m => ({ default: m.CloserCallRoom })))
const CloserDashboard = lazy(() => import('./business/pages/CloserDashboard').then(m => ({ default: m.CloserDashboard })))
const CloserFormules = lazy(() => import('./business/pages/CloserFormules').then(m => ({ default: m.CloserFormules })))
const CloserAgenda = lazy(() => import('./business/pages/CloserAgenda').then(m => ({ default: m.CloserAgenda })))
const CloserFactures = lazy(() => import('./business/pages/CloserFactures').then(m => ({ default: m.CloserFactures })))
const OwnerFactures = lazy(() => import('./business/pages/OwnerFactures').then(m => ({ default: m.OwnerFactures })))
const BusinessRevenue = lazy(() => import('./business/pages/BusinessRevenue').then(m => ({ default: m.BusinessRevenue })))
const BusinessHelpCenter = lazy(() => import('./business/pages/BusinessHelpCenter'))
const SalesHelpCenter = lazy(() => import('./pages/SalesHelpCenter'))
const BusinessCheckout = lazy(() => import('./business/pages/BusinessCheckout'))
const BusinessReturn = lazy(() => import('./business/pages/BusinessReturn'))

// Owner-only route guard for business pages (Head of Sales also allowed)
function OwnerOnlyRoute({ children }: { children: React.ReactNode }) {
  const { isTeamMember, teamMember } = useBusinessAuth()
  const isHeadOfSales = isTeamMember && teamMember?.role === 'Head of Sales'
  const isAdmin = isTeamMember && teamMember?.role === 'Admin'
  if (isTeamMember && !isHeadOfSales && !isAdmin) return <Navigate to="/business/dashboard" replace />
  return <>{children}</>
}

// Guard: team members must acknowledge onboarding before accessing other pages
function TeamOnboardingGuard({ children }: { children: React.ReactNode }) {
  const { isTeamMember, teamMember } = useBusinessAuth()
  if (isTeamMember && !teamMember?.onboarding_acknowledged) {
    return <Navigate to="/business/organisation" replace />
  }
  return <>{children}</>
}

// Wrapper to use BusinessAuth inside routes
function OwnerOnlyWrapper({ children }: { children: React.ReactNode }) {
  return <OwnerOnlyRoute>{children}</OwnerOnlyRoute>
}

// Campaign route guard: owner always, Head of Sales only if can_manage_campaigns
function CampaignGuard({ children }: { children: React.ReactNode }) {
  const { isTeamMember, teamMember } = useBusinessAuth()
  if (!isTeamMember) return <>{children}</>
  if (teamMember?.role === 'Admin') return <>{children}</>
  if (teamMember?.role === 'Head of Sales' && teamMember?.can_manage_campaigns) return <>{children}</>
  return <Navigate to="/business/dashboard" replace />
}

// Guard: Solo plan users cannot access team/factures/report
function SoloRedirect({ children }: { children: React.ReactNode }) {
  const { isSolo, isTeamMember } = useBusinessAuth()
  if (isSolo && !isTeamMember) return <Navigate to="/business/dashboard" replace />
  return <>{children}</>
}

// Guard: plans without acquisition cannot access campagnes/acquisition
function AcquisitionRedirect({ children }: { children: React.ReactNode }) {
  const { hasAcquisition, isTeamMember } = useBusinessAuth()
  if (!hasAcquisition && !isTeamMember) return <Navigate to="/business/dashboard" replace />
  return <>{children}</>
}

// CRM route wrapper: everyone sees the same CRM view
function BusinessCRMRouter() {
  return <BusinessCRM />
}

function CallDetailsRouter() {
  const { teamMember } = useBusinessAuth()
  if (teamMember?.role === 'Setter') return <SetterCallDetails />
  return <CloserCallDetails />
}

function FacturesRouter() {
  const { isTeamMember, teamMember } = useBusinessAuth()
  const isOwnerOrHoS = !isTeamMember || teamMember?.role === 'Head of Sales' || teamMember?.role === 'Admin'
  if (isOwnerOrHoS) return <OwnerFactures />
  return <CloserFactures />
}


// Page d'accueil intelligente (ouvre le dernier outil utilisé) : landing immédiate si non connecté, loading si session détectée
function SmartHome() {
  const { user, loading, isBusinessUser, hasSalesAccess, profile, profileReady } = useAuth()
  const navigate = useNavigate()
  const [product, setProduct] = useState<'sales' | 'business' | 'choice' | 'loading'>('loading')

  useEffect(() => {
    // 1. Check query params (these are intentional redirects, handle immediately)
    const params = new URLSearchParams(window.location.search)
    if (params.has('sales')) {
      localStorage.setItem('closeos_product', 'sales')
      window.history.replaceState({}, '', '/')
      setProduct('sales')
      return
    }
    if (params.has('business')) {
      localStorage.setItem('closeos_product', 'business')
      navigate('/business', { replace: true })
      return
    }
    // CRM produit suspendu — redirige vers Business Solo
    if (params.has('crm')) {
      localStorage.setItem('closeos_product', 'business')
      navigate('/business', { replace: true })
      return
    }

    // 2. Wait for auth AND profile to finish before deciding
    if (loading || !profileReady) return

    // 3. Dernier outil utilisé (Sales / Business / Sign) : prioritaire sur tout le reste
    const last = getLastProduct()
    if (last === 'sign') {
      const url = signHomeUrl()
      if (url.startsWith('http')) window.location.replace(url); else navigate(url, { replace: true })
      return
    }
    if (last === 'business') {
      navigate(user && isBusinessUser ? '/business/dashboard' : '/business', { replace: true })
      return
    }
    if (last === 'sales') {
      if (user && hasSalesAccess) { navigate('/dashboard', { replace: true }); return }
      if (user && isBusinessUser) { navigate('/business/dashboard', { replace: true }); return }
      setProduct('sales')
      return
    }

    // 4. Pas encore d'outil utilisé : si connecté, produit du compte
    if (user) {
      if (isBusinessUser) {
        navigate('/business/dashboard', { replace: true })
        return
      }
      return // Sales users handled by the render below
    }

    // 5. Check localStorage preference (only for non-logged-in users)
    const saved = localStorage.getItem('closeos_product')
    if (saved === 'sales') { setProduct('sales'); return }
    if (saved === 'business') { navigate('/business', { replace: true }); return }
    if (saved === 'crm') { localStorage.setItem('closeos_product', 'business'); navigate('/business', { replace: true }); return }

    // 6. No preference → show choice
    setProduct('choice')
  }, [navigate, loading, user, isBusinessUser, hasSalesAccess, profileReady, profile])

  // Sans « dernier outil » connu : comportement historique (Business → Business, sinon Sales)
  const lastKnown = getLastProduct()
  if (!lastKnown && !loading && user && isBusinessUser) return <Navigate to="/business/dashboard" replace />
  if (!lastKnown && !loading && user && !isBusinessUser) return <Navigate to="/dashboard" replace />

  // While auth loads, check for cached session
  if (loading) {
    const hasCachedSession = Object.keys(localStorage).some(
      k => k.startsWith('sb-') && k.endsWith('-auth-token')
    )
    if (hasCachedSession) {
      // Show neutral loader based on localStorage preference (Business / CRM / default Sales)
      const savedProduct = localStorage.getItem('closeos_product')
      if (savedProduct === 'business') {
        return <div className="flex items-center justify-center min-h-screen bg-[#f4f2f1] dark:bg-neutral-900"><div className="w-10 h-10 border-4 border-stone-300 border-t-stone-900 rounded-full animate-spin" /></div>
      }
      if (savedProduct === 'crm') {
        return <div className="flex items-center justify-center min-h-screen bg-white"><div className="w-10 h-10 border-4 border-blue-100 border-t-[#3B82F6] rounded-full animate-spin" /></div>
      }
      return <LoadingScreen />
    }
  }

  if (product === 'loading') return null

  if (product === 'choice') {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <EcosystemChoice
          onChooseSales={() => {
            localStorage.setItem('closeos_product', 'sales')
            setProduct('sales')
          }}
          onChooseBusiness={() => {
            localStorage.setItem('closeos_product', 'business')
            navigate('/business')
          }}
          onChooseCRM={() => {
            localStorage.setItem('closeos_product', 'business')
            navigate('/business/checkout?plan=solo')
          }}
        />
      </Suspense>
    )
  }

  return (
    <Suspense fallback={<LoadingScreen />}>
      <LandingPage />
    </Suspense>
  )
}

// Composant de protection des routes
function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading, isBusinessOnly, profileReady } = useAuth()

  if (loading || !profileReady) return <LoadingScreen />

  if (!user) {
    return <Navigate to="/" replace />
  }

  // Compte Business sans espace Sales : jamais dans Sales, on le renvoie dans son espace Business.
  if (isBusinessOnly) {
    return <Navigate to="/business/dashboard" replace />
  }

  return <>{children}</>
}

// Routes /kpi and /setter-kpi follow the user's role:
// - Closer: only /kpi (visiting /setter-kpi → redirect to /kpi)
// - Setter: only /setter-kpi (visiting /kpi → redirect to /setter-kpi)
// - Setter-Closer: both pages accessible
function RoleKpiGuard({ children, target }: { children: React.ReactNode; target: 'closer' | 'setter' }) {
  const { role } = useAuth()
  if (role === 'Setter-Closer') return <>{children}</>
  if (target === 'closer' && role === 'Setter') return <Navigate to="/setter-kpi" replace />
  if (target === 'setter' && role === 'Closer') return <Navigate to="/kpi" replace />
  return <>{children}</>
}

// Wrapper pour cacher l'onboarding sur certaines pages
function OnboardingWrapper({ onComplete }: { onComplete?: () => void }) {
  const location = useLocation();

  const hiddenPaths = ['/welcome-founder', '/checkout', '/return', '/choose-plan', '/business'];

  if (hiddenPaths.some(path => location.pathname === path || location.pathname.startsWith(path + '/'))) {
    return null;
  }

  return <OnboardingModal onComplete={onComplete} />;
}

function AuthenticatedApp() {
  const { user, loading, isBusinessOnly, profile, updateProfile } = useAuth()
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState<'profile' | 'security' | 'organization'>('profile')
  const [isTutorialOpen, setIsTutorialOpen] = useState(false);
  const location = useLocation()

  // Gestion de la visibilité de la bulle CookieYes
  useEffect(() => {
    const p = location.pathname;
    const showCookieYes = p === '/' || p === '/business' || p === '/landing' || p === '/sales'
      || p === '/tarifs' || p.startsWith('/fonctionnalites')
      || p === '/login' || p === '/register' || p === '/checkout'
      || p === '/business/login' || p === '/business/register' || p === '/business/checkout'
      || p === '/mentions-legales' || p === '/cgu' || p === '/cgv' || p === '/confidentialite'
      || p === '/business/politique-utilisation'
      || p === '/sign' || p === '/sign/cgv' || p === '/sign/confidentialite' || p === '/sign/securite';

    if (showCookieYes) {
      document.body.classList.remove('hide-cookieyes');
    } else {
      document.body.classList.add('hide-cookieyes');
    }
  }, [location.pathname]);

  // Check for password reset
  useEffect(() => {
    if (user && !loading) {
      const params = new URLSearchParams(location.search);
      if (params.get('reset_password') === 'true') {
        window.history.replaceState({}, '', window.location.pathname);
        setSettingsInitialTab('security');
        setIsSettingsOpen(true);
      } else if (params.get('org_joined') === 'true') {
        window.history.replaceState({}, '', window.location.pathname);
        setSettingsInitialTab('organization');
        setIsSettingsOpen(true);
      }
    }
  }, [user, loading, location.search]);

  // Show tutorial for any user who hasn't completed it yet
  useEffect(() => {
    if (user && !loading && user.user_metadata?.role && user.user_metadata?.tutorial_completed !== true && !isTutorialOpen) {
      setIsTutorialOpen(true);
    }
  }, [user, loading]);

  // Plus de blocage global : la landing et les routes publiques s'affichent immédiatement.
  // Le spinner ne s'affiche que dans ProtectedRoute pour les pages nécessitant une connexion.
  const isCrmPath = location.pathname.startsWith('/crm') || location.pathname.startsWith('/c/')
  const isBusinessPath = location.pathname.startsWith('/business')
  const isSignPath = location.pathname.startsWith('/sign')
  const isSignDocPath = location.pathname.startsWith('/sign/s/')
  const suspenseFallback = isSignDocPath
    ? <SignDocLoading />
    : isCrmPath
    ? <div className="flex items-center justify-center min-h-screen bg-white"><div className="w-10 h-10 border-4 border-blue-100 border-t-[#3B82F6] rounded-full animate-spin" /></div>
    : isBusinessPath
    ? <div className="flex items-center justify-center min-h-screen bg-[#f4f2f1] dark:bg-neutral-900"><div className="w-10 h-10 border-4 border-stone-300 border-t-stone-900 rounded-full animate-spin" /></div>
    : isSignPath
    ? <div className="flex items-center justify-center min-h-screen bg-[#0d0d0d]"><div className="w-10 h-10 border-4 border-white/10 border-t-lime-400 rounded-full animate-spin" /></div>
    : <LoadingScreen />

  // Sous-domaine dédié sign.closeos.fr : la racine et tout chemin hors /sign sont renvoyés
  // vers l'espace Sign (sign.closeos.fr/ → landing Sign, /login → /sign/login, etc.).
  const onSignHost = typeof window !== 'undefined' && window.location.hostname === 'sign.closeos.fr'
  if (onSignHost && !location.pathname.startsWith('/sign')) {
    return <Navigate to={`/sign${location.pathname === '/' ? '' : location.pathname}${location.search}`} replace />
  }

  return (
    <>
      <Suspense fallback={suspenseFallback}>
      <Routes>
        {/* CloseOS Sign — toutes les routes /sign partagent le provider de langue (FR/EN) */}
        <Route element={<SignLangProvider><Outlet /></SignLangProvider>}>
        <Route path="/sign" element={<SignLanding />} />
        <Route path="/sign/login" element={<SignLogin />} />
        <Route path="/sign/s/:token" element={<SignPublic />} />
        <Route path="/sign/rep/:token" element={<SignRepSpace />} />
        <Route path="/sign/join/:token" element={<SignJoin />} />
        <Route path="/sign/team" element={<SignMemberProtected><SignMemberSpace /></SignMemberProtected>} />
        <Route path="/sign/verify/:certificateId" element={<SignVerify />} />
        <Route path="/sign/owner/:token" element={<SignOwnerSign />} />
        <Route path="/sign/abonnement" element={<SignCheckout />} />
        <Route path="/sign/cgv" element={<SignCGV />} />
        <Route path="/sign/confidentialite" element={<SignConfidentialite />} />
        <Route path="/sign/securite" element={<SignSecurite />} />
        <Route path="/sign/app/contrat" element={<SignProtected><SignContractEditor /></SignProtected>} />
        <Route path="/sign/app/contrat/:id" element={<SignProtected><SignContractEditor /></SignProtected>} />
        <Route path="/sign/app" element={<SignProtected><SignLayout /></SignProtected>}>
          <Route index element={<SignHome />} />
          <Route path="nouveau" element={<SignNewContract />} />
          <Route path="contrats" element={<SignContracts />} />
          <Route path="contacts" element={<SignContacts />} />
          <Route path="contacts/:id" element={<SignContactDetail />} />
          <Route path="profil" element={<SignProfile />} />
          <Route path="equipe" element={<SignTeam />} />
          <Route path="template/:id" element={<SignTemplateDashboard />} />
        </Route>
        </Route>

        {/* Business Landing */}
        <Route path="/business" element={<BusinessLanding />} />
        <Route path="/buisness" element={<Navigate to="/business" replace />} />

        {/* Business Public Docs (API) */}
        <Route path="/business/docs/api" element={<BusinessDocsAPI />} />
        <Route path="/docs/api" element={<Navigate to="/business/docs/api" replace />} />

        {/* Business Public Routes */}
        <Route path="/business/login" element={
          <BusinessAuthProvider>
            <BusinessLogin />
          </BusinessAuthProvider>
        } />
        <Route path="/business/register" element={<Navigate to="/business/checkout" replace />} />
        <Route path="/business/checkout" element={
          <BusinessAuthProvider>
            <BusinessCheckout />
          </BusinessAuthProvider>
        } />
        <Route path="/business/return" element={
          <BusinessAuthProvider>
            <BusinessReturn />
          </BusinessAuthProvider>
        } />
        <Route path="/business/invitation/:token" element={<BusinessInvitation />} />
        <Route path="/business/admin-referral" element={<BusinessAdminReferral />} />
        <Route path="/sales/amb" element={<Suspense fallback={<LoadingScreen />}><SalesAmbassadorAdmin /></Suspense>} />
        <Route path="/sales/amb/d/:token" element={<Suspense fallback={<LoadingScreen />}><SalesAmbassadorDashboard /></Suspense>} />

        {/* Business Protected Routes */}
        <Route path="/business" element={
          <BusinessAuthProvider>
            <BusinessLangWrapper>
            <BusinessProspectsProvider>
              <BusinessGoogleCalendarProvider>
                <BusinessChannelPromptProvider>
                  <BusinessLayout />
                  <BusinessOnboardingModal />
                  <BusinessWhatsNewModal />
                </BusinessChannelPromptProvider>
              </BusinessGoogleCalendarProvider>
            </BusinessProspectsProvider>
            </BusinessLangWrapper>
          </BusinessAuthProvider>
        }>
          <Route path="dashboard" element={<TeamOnboardingGuard><BusinessDashboard /></TeamOnboardingGuard>} />
          <Route path="aide" element={<BusinessHelpCenter />} />
          <Route path="crm" element={<TeamOnboardingGuard><BusinessCRMRouter /></TeamOnboardingGuard>} />
          <Route path="pipeline-owner" element={<OwnerOnlyWrapper><BusinessPipeline /></OwnerOnlyWrapper>} />
          {/* KPI classique retiré — utiliser setter-kpi et closer-kpi */}
          <Route path="campagnes" element={<AcquisitionRedirect><CampaignGuard><BusinessCampaigns /></CampaignGuard></AcquisitionRedirect>} />
          <Route path="formulaires" element={<AcquisitionRedirect><CampaignGuard><BusinessForms /></CampaignGuard></AcquisitionRedirect>} />
          <Route path="acquisition" element={<AcquisitionRedirect><OwnerOnlyWrapper><BusinessAcquisition /></OwnerOnlyWrapper></AcquisitionRedirect>} />
          <Route path="objectifs" element={<TeamOnboardingGuard><BusinessObjectives /></TeamOnboardingGuard>} />
          <Route path="formules" element={<TeamOnboardingGuard><BusinessFormules /></TeamOnboardingGuard>} />
          <Route path="rendez-vous" element={<TeamOnboardingGuard><BusinessAppointments /></TeamOnboardingGuard>} />
          <Route path="rappels" element={<TeamOnboardingGuard><BusinessReminders /></TeamOnboardingGuard>} />
          <Route path="emailing" element={<OwnerOnlyWrapper><BusinessEmailing /></OwnerOnlyWrapper>} />
          <Route path="report" element={<SoloRedirect><OwnerOnlyWrapper><BusinessReport /></OwnerOnlyWrapper></SoloRedirect>} />
          <Route path="revenue" element={<OwnerOnlyWrapper><BusinessRevenue /></OwnerOnlyWrapper>} />
          <Route path="team" element={<SoloRedirect><TeamOnboardingGuard><BusinessTeam /></TeamOnboardingGuard></SoloRedirect>} />
          <Route path="closers" element={<Navigate to="/business/team" replace />} />
          <Route path="setters" element={<Navigate to="/business/team" replace />} />
          <Route path="pipeline" element={<TeamOnboardingGuard><CloserPipeline /></TeamOnboardingGuard>} />
          <Route path="disponibilite" element={<TeamOnboardingGuard><CloserDisponibilite /></TeamOnboardingGuard>} />
          <Route path="closer-kpi" element={<TeamOnboardingGuard><CloserKPI /></TeamOnboardingGuard>} />
          <Route path="setter-kpi" element={<TeamOnboardingGuard><SetterKPI /></TeamOnboardingGuard>} />
          <Route path="closer-objectifs" element={<TeamOnboardingGuard><CloserObjectifs /></TeamOnboardingGuard>} />
          <Route path="appels" element={<TeamOnboardingGuard><CloserAppels /></TeamOnboardingGuard>} />
          <Route path="appels/:id" element={<TeamOnboardingGuard><CallDetailsRouter /></TeamOnboardingGuard>} />
          <Route path="agenda" element={<TeamOnboardingGuard><CloserAgenda /></TeamOnboardingGuard>} />
          <Route path="factures" element={<SoloRedirect><TeamOnboardingGuard><FacturesRouter /></TeamOnboardingGuard></SoloRedirect>} />
          <Route path="organisation" element={<BusinessOrganization />} />
          <Route path="test" element={<BusinessTest />} />
        </Route>

        {/* Business Cockpit (standalone, hors layout) */}
        <Route path="/business/cockpit" element={
          <BusinessAuthProvider>
            <BusinessProspectsProvider>
              <BusinessChannelPromptProvider>
                <CloserCallRoom />
              </BusinessChannelPromptProvider>
            </BusinessProspectsProvider>
          </BusinessAuthProvider>
        } />

        {/* ─── CloseOS CRM (produit retiré) ─── */}
        {/* Landing, connexion et inscription CRM supprimées et rendues inaccessibles */}
        <Route path="/crm" element={<Navigate to="/business" replace />} />
        <Route path="/crm/login" element={<Navigate to="/business" replace />} />
        <Route path="/crm/checkout" element={<Navigate to="/business" replace />} />
        <Route path="/crm/register" element={<Navigate to="/business" replace />} />

        <Route path="/crm" element={<CRMLayout />}>
          <Route path="dashboard" element={<CRMDashboard />} />
          <Route path="contacts" element={<CRMContacts />} />
          <Route path="offres" element={<CRMOffers />} />
          <Route path="pipeline" element={<CRMPipeline />} />
          <Route path="campagnes" element={<CRMCampaigns />} />
          <Route path="acquisition" element={<CRMAcquisition />} />
          <Route path="integrations" element={<CRMIntegrations />} />
        </Route>

        {/* Routes Publiques */}
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/book/:slug" element={<PublicBooking />} />
        <Route path="/capture/:slug" element={<CaptureForm />} />
        <Route path="/c/:slug" element={<CRMCapture />} />
        <Route path="/f/:slug" element={<PublicForm />} />
        <Route path="/og-preview" element={<OGPreview />} />
        <Route path="/appointment/:token" element={<AppointmentManage />} />
        <Route path="/view/:token" element={<SpectatorPage />} />
        <Route path="/mentions-legales" element={<Legal />} />
        <Route path="/cgu" element={<CGU />} />
        <Route path="/cgv" element={<CGV />} />
        <Route path="/confidentialite" element={<PrivacyPolicy />} />
        <Route path="/business/politique-utilisation" element={<BusinessPolitiqueUtilisation />} />

        <Route path="/landing" element={<LandingPage />} />
        <Route path="/sales" element={<LandingPage />} />
        <Route path="/tarifs" element={<Tarifs />} />
        <Route path="/fonctionnalites" element={<FonctionnalitesHub />} />
        <Route path="/fonctionnalites/crm-closer" element={<CrmCloser />} />
        <Route path="/comparatifs/alternative-iclosed" element={<AlternativeIclosed />} />
        <Route path="/comparatifs/closeos-vs-iclosed" element={<CloseosVsIclosed />} />

        {/* Contenu editorial. Les hubs restent en noindex tant qu'une collection
            compte moins de 3 entrees (voir src/content/collections.ts). */}
        <Route path="/glossaire" element={<CollectionHub collection="glossaire" />} />
        <Route path="/glossaire/:slug" element={<ContentEntryPage collection="glossaire" />} />
        <Route path="/ressources" element={<CollectionHub collection="ressources" />} />
        <Route path="/ressources/:slug" element={<ContentEntryPage collection="ressources" />} />
        <Route path="/guides" element={<CollectionHub collection="guides" />} />
        <Route path="/guides/:slug" element={<ContentEntryPage collection="guides" />} />
        <Route path="/integrations" element={<CollectionHub collection="integrations" />} />
        <Route path="/integrations/:slug" element={<ContentEntryPage collection="integrations" />} />
        <Route path="/cas-usage" element={<CollectionHub collection="cas-usage" />} />
        <Route path="/cas-usage/:slug" element={<ContentEntryPage collection="cas-usage" />} />
        <Route path="/clients" element={<CollectionHub collection="clients" />} />
        <Route path="/clients/:slug" element={<ContentEntryPage collection="clients" />} />
        <Route path="/comparatifs" element={<ComparatifsHub />} />
        <Route path="/nouveautes" element={<Nouveautes />} />
        <Route
          path="/"
          element={<SmartHome />}
        />


        {/* Routes Paiement & Onboarding */}
        <Route path="/checkout" element={<CheckoutForm />} />
        <Route path="/return" element={<Return />} />
        <Route
          path="/welcome-founder"
          element={
            <ProtectedRoute>
              <WelcomeFounder />
            </ProtectedRoute>
          }
        />
        <Route path="/confirm-email-change" element={<ConfirmEmailUpdate />} />
        <Route path="/retention" element={<SubscriptionRetention />} />

        {/* 👇 NOUVELLE ROUTE SÉPARÉE : Coming Soon (Hors du Layout) */}
        <Route
          path="/coming-soon"
          element={
            <ProtectedRoute>
              <ComingSoon />
            </ProtectedRoute>
          }
        />

        {/* Route Appel Plein Écran */}
        <Route
          path="/live-call"
          element={
            <ProtectedRoute>
              <FounderOnlyGuard>
                <CallRoom />
              </FounderOnlyGuard>
            </ProtectedRoute>
          }
        />

        {/* APPLICATION PROTÉGÉE (AVEC MENU LATÉRAL) */}
        <Route
          element={
            <ProtectedRoute>
              <Layout onOpenSettings={() => setIsSettingsOpen(true)} />
            </ProtectedRoute>
          }
        >
          {/* 👇 J'AI REMIS LE DASHBOARD ICI */}
          <Route path="dashboard" element={<Dashboard />} />

          <Route path="pipeline" element={<Pipeline />} />
          <Route path="contacts" element={<Contacts />} />
          <Route path="offers" element={<Offers />} />
          <Route path="agenda" element={<AgendaErrorBoundary><Agenda /></AgendaErrorBoundary>} />
          <Route path="appels" element={<CallsPage />} />
          <Route path="appels/:id" element={<CallDetails />} />
          <Route path="telephony" element={<TelephonyPage />} />
          <Route path="ai-coach" element={<AICoachPage />} />
          <Route path="factures" element={<InvoicesPage />} />
          <Route path="kpi" element={<RoleKpiGuard target="closer"><KPIPage /></RoleKpiGuard>} />
          <Route path="setter-kpi" element={<RoleKpiGuard target="setter"><SetterKPIPage /></RoleKpiGuard>} />
          <Route path="rendez-vous" element={<RendezVous />} />
          <Route path="messages" element={<MessagesPage />} />
          <Route path="reminders" element={<RemindersPage />} />
          <Route path="settings/booking" element={<BookingSettings />} />
          <Route path="aide" element={<SalesHelpCenter />} />

          {/* Si page inconnue dans le layout, on renvoie vers le dashboard */}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>

        {/* 404 — Page non trouvée (catch-all public) */}
        <Route path="*" element={<NotFound />} />
      </Routes>
      </Suspense>

      {user && !isBusinessOnly && !location.pathname.startsWith('/business') && !location.pathname.startsWith('/sign') && !location.pathname.startsWith('/capture') && !location.pathname.startsWith('/c/') && !location.pathname.startsWith('/book') && (
        <>
          <TrialExpiredModal />
          <OnboardingWrapper onComplete={() => {
            if (user?.user_metadata?.tutorial_completed !== true) {
              setIsTutorialOpen(true);
            }
          }} />
          <WhatsNewV5Modal />
          {isTutorialOpen && (
            <Suspense fallback={null}>
              <OnboardingTutorial
                onComplete={async () => {
                  setIsTutorialOpen(false);
                  await updateProfile({ tutorial_completed: true });
                }}
              />
            </Suspense>
          )}
          <Suspense fallback={null}>
            <SettingsModal
              isOpen={isSettingsOpen}
              onClose={() => { setIsSettingsOpen(false); setSettingsInitialTab('profile'); }}
              initialTab={settingsInitialTab}
            />
          </Suspense>
        </>
      )}
    </>
  )
}

import { SiteAnalytics } from './components/SiteAnalytics'

// Haut de page à chaque changement de page ; si l'URL vise une section (/business#crm),
// on attend que la page (chargée à la demande) l'affiche puis on y descend.
function ScrollToTop() {
  const { pathname, hash } = useLocation()
  useEffect(() => {
    if (!hash) { window.scrollTo(0, 0); return }
    const id = decodeURIComponent(hash.slice(1))
    let tries = 0
    const timer = window.setInterval(() => {
      const el = document.getElementById(id)
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); window.clearInterval(timer) }
      else if (++tries > 40) window.clearInterval(timer)
    }, 100)
    return () => window.clearInterval(timer)
  }, [pathname, hash])
  return null
}

function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <AuthProvider>
        <LanguageProvider>
        <GoogleCalendarProvider>
          <PrivacyProvider>
            <OrganizationProvider>
            <ProspectsProvider>
              <InternalContactsProvider>
                <OffersProvider>
                  <MeetingsProvider>
                    <CallsProvider>
                      <MessagesProvider>
                        <UpgradeProvider>
                          <AuthenticatedApp />
                        </UpgradeProvider>
                        <GcalProspectImporter />
                        <SiteAnalytics />
                        <ErrorReportModal />
                        <ErrorReportTrigger />
                        <Toaster
                          position="top-right"
                          toastOptions={{
                            duration: 4000,
                            style: {
                              background: '#1e293b',
                              color: '#e2e8f0',
                              border: '1px solid #334155',
                              borderRadius: '12px',
                            },
                            error: {
                              iconTheme: { primary: '#ef4444', secondary: '#1e293b' },
                            },
                            success: {
                              iconTheme: { primary: '#22c55e', secondary: '#1e293b' },
                            },
                          }}
                        />
                      </MessagesProvider>
                    </CallsProvider>
                  </MeetingsProvider>
                </OffersProvider>
              </InternalContactsProvider>
            </ProspectsProvider>
            </OrganizationProvider>
          </PrivacyProvider>
        </GoogleCalendarProvider>
        </LanguageProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App