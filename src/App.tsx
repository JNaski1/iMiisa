import { useEffect, useMemo, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import {
  accountRequest,
  getAppContext,
  ImiisaApiError,
  protectedRequest,
  transcribeDiaryAudio,
  uploadPhoto,
  type ApiComment,
  type ApiContext,
  type ApiDayEntry,
  type ApiFamily,
  type ApiFamilyMember,
  type ApiPhoto,
  type ApiReaction,
  type FamilyRole,
} from "./lib/imiisaApi";
import { initialAuthCallback, supabase } from "./lib/supabase";
import {
  consumeAuthCallback,
  createAuthRedirectUrl,
  resolveAuthCallback,
} from "./lib/authCallback";
import "./App.css";

type Baby = {
  id: string;
  name: string;
  birth_date?: string | null;
};

type PhotoRecord = {
  id: string;
  photo_date: string;
  photo_path: string;
  photo_thumb_url?: string;
  photo_full_url?: string;
  is_favorite: boolean;
  memory_caption: string | null;
};

type PhotoComment = {
  id: string;
  photo_id: string;
  body: string;
  created_at: string;
  author_name: string | null;
  created_by: string | null;
};

type PhotoReaction = {
  id: string;
  photo_id: string;
  emoji: string;
  created_by: string | null;
  reactor_name: string;
};

type JournalPhase =
  | "ready"
  | "recording"
  | "transcribing"
  | "processing"
  | "review"
  | "saving"
  | "saved";

type SupabaseErrorShape = {
  code?: string | null;
  message: string;
  details?: string | null;
  hint?: string | null;
};

function toErrorShape(error: unknown): SupabaseErrorShape {
  if (error instanceof ImiisaApiError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof Error) return { message: error.message };
  return { message: "Tuntematon virhe" };
}

type MainTab = "photos" | "favorites" | "memories";

const REACTION_EMOJIS = ["❤️", "😍", "🥰", "😂"] as const;
const MEMORY_TAGS = [
  "Ensimmäinen kuva",
  "Ensimmäinen päivä kotona",
  "Ensimmäinen yö kotona",
  "Ensimmäinen hymy",
  "Ensimmäinen nauru",
  "Ensimmäinen katsekontakti",
  "Ensimmäinen kylpy",
  "Ensimmäinen ruokailu",
  "Ensimmäinen kiinteä ruoka",
  "Ensimmäinen hammas",
  "Ensimmäinen kääntyminen",
  "Ensimmäinen ryömiminen",
  "Ensimmäinen konttaaminen",
  "Ensimmäinen seisomaan nousu",
  "Ensimmäiset askeleet",
  "Oppi kävelemään",
  "Ensimmäinen juoksu",
  "Oppi hyppäämään",
  "Oppi pukemaan itse",
  "Oppi syömään itse",
  "Ensimmäinen sana",
  "Ensimmäiset sanat",
  "Ensimmäiset lauseet",
  "Ensimmäinen lempilelu",
  "Ensimmäinen piirustus",
  "Ensimmäinen potalla käynti",
  "Ensimmäinen hiustenleikkaus",
  "Ensimmäinen retki",
  "Ensimmäinen matka",
  "Ensimmäinen yhteinen lomamatka",
  "Ensimmäinen lentomatka",
  "Ensimmäinen mökkireissu",
  "Ensimmäinen uimareissu",
  "Ensimmäinen uimakerta",
  "Ensimmäinen leikkipuistokäynti",
  "Ensimmäinen pyöräilykokemus",
  "Ensimmäinen harrastus",
  "Ensimmäinen ystävä",
  "Ensimmäinen kohtaaminen eläimen kanssa",
  "Ensimmäinen kerta isovanhempien kanssa",
  "Ensimmäinen kerta kummien kanssa",
  "Ensimmäinen päiväkotipäivä",
  "Ensimmäinen päivä hoidossa",
  "Ensimmäinen yö omassa sängyssä",
  "Ensimmäinen syntymäpäivä",
  "Toinen syntymäpäivä",
  "Kolmas syntymäpäivä",
  "Ensimmäinen joulu",
  "Ensimmäinen juhannus",
  "Ensimmäinen pääsiäinen",
  "Ensimmäinen vappu",
  "Ensimmäinen lumipäivä",
  "Ensimmäinen pulkkamäki",
  "Ensimmäinen piparkakku",
  "Ensimmäinen marjaretki",
  "Ensimmäinen metsäretki",
  "Ensimmäinen eläintarhakäynti",
  "Ensimmäinen museokäynti",
  "Ensimmäinen laululeikki",
  "Ensimmäinen tanssi",
  "Ensimmäinen satutuokio",
  "Ensimmäinen oma kirja",
  "Ensimmäinen oma reppu",
  "Ensimmäinen hammaslääkärikäynti",
  "Ensimmäinen lääkärikäynti",
  "Ensimmäinen pihaleikki",
  "Ensimmäinen pyjama-aamu",
  "Ensimmäinen yhteiskuva sisarusten kanssa",
  "Ensimmäinen perhepotretti",
] as const;
const MEMORY_LABEL_SET: Set<string> = new Set(MEMORY_TAGS);
const SIGNED_URL_TTL_SECONDS = 15 * 60;
const THUMBNAIL_CACHE_VERSION = "thumb-v3";
type SignedUrlVariant = "thumb" | "full";

function getSignedUrlCacheKey(path: string, variant: SignedUrlVariant) {
  if (variant === "thumb") return `${THUMBNAIL_CACHE_VERSION}:${path}`;
  return `${variant}:${path}`;
}

function readCachedSignedUrl(
  cache: Map<string, string>,
  path: string,
  variant: SignedUrlVariant
) {
  return cache.get(getSignedUrlCacheKey(path, variant)) ?? null;
}

function getDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatPhotoDate(dateStr: string) {
  return new Date(`${dateStr}T12:00:00`).toLocaleDateString("fi-FI", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatMonthLabel(dateStr: string) {
  return new Date(`${dateStr}T12:00:00`).toLocaleDateString("fi-FI", {
    month: "long",
    year: "numeric",
  });
}

function formatCommentTime(iso: string) {
  const d = new Date(iso);
  const todayKey = getDateKey(new Date());
  const dayKey = getDateKey(d);
  const time = d.toLocaleTimeString("fi-FI", { hour: "2-digit", minute: "2-digit" });
  if (dayKey === todayKey) return `klo ${time}`;
  return `${d.toLocaleDateString("fi-FI", { day: "numeric", month: "numeric" })} · klo ${time}`;
}

function getCommentFailureMessage(error: SupabaseErrorShape, action: "insert" | "update" | "delete") {
  if (error.code === "42501") {
    if (action === "insert") return "Kommenttia ei voitu tallentaa käyttöoikeuksien takia. Yritä myöhemmin uudelleen.";
    if (action === "update") return "Kommenttia ei voitu muokata käyttöoikeuksien takia.";
    return "Kommenttia ei voitu poistaa käyttöoikeuksien takia.";
  }
  if (action === "insert") return "Kommenttia ei voitu tallentaa. Tarkista yhteys ja yritä uudelleen.";
  if (action === "update") return "Kommentin muokkaus epäonnistui.";
  return "Kommentin poisto epäonnistui.";
}

function getPhotoFeatureFailureMessage(error: SupabaseErrorShape, action: "favorite" | "memory") {
  if (error.code === "PGRST204") {
    return action === "favorite"
      ? "Suosikkeja ei voitu tallentaa. Varmista, että tietokannan migraatiot on ajettu."
      : "Muistoa ei voitu tallentaa. Varmista, että tietokannan migraatiot on ajettu.";
  }
  if (error.code === "42501") {
    return action === "favorite"
      ? "Suosikkia ei voitu tallentaa käyttöoikeuksien takia."
      : "Muistoa ei voitu tallentaa käyttöoikeuksien takia.";
  }
  return action === "favorite" ? "Suosikin tallennus epäonnistui." : "Muiston tallennus epäonnistui.";
}

export default function App() {
  const COMMENT_AUTHOR_NAME_KEY = "imiisa_comment_author_name";

  const readCommentAuthorName = (): string | null => {
    try {
      const raw = localStorage.getItem(COMMENT_AUTHOR_NAME_KEY);
      if (!raw) return null;
      const trimmed = raw.trim();
      return trimmed ? trimmed : null;
    } catch {
      return null;
    }
  };

  const writeCommentAuthorName = (name: string) => {
    try {
      localStorage.setItem(COMMENT_AUTHOR_NAME_KEY, name);
    } catch {
      // ignore
    }
  };

  const initialCommentAuthorName = readCommentAuthorName();

  const [authLoading, setAuthLoading] = useState(true);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authMode, setAuthMode] = useState<"signin" | "signup" | "reset" | "password">(
    initialAuthCallback.action ? "password" : "signin",
  );
  const authCallbackRef = useRef(initialAuthCallback);
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authName, setAuthName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [appContext, setAppContext] = useState<ApiContext | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [families, setFamilies] = useState<ApiFamily[]>([]);
  const [currentFamilyId, setCurrentFamilyId] = useState("");
  const [currentBaby, setCurrentBaby] = useState<Baby | null>(null);
  const [selectedBabyId, setSelectedBabyId] = useState("");
  const [newFamilyName, setNewFamilyName] = useState("");
  const [newBabyName, setNewBabyName] = useState("");
  const [newBabyBirthDate, setNewBabyBirthDate] = useState("");
  const [newFamilyDialogOpen, setNewFamilyDialogOpen] = useState(false);
  const [familyDialogOpen, setFamilyDialogOpen] = useState(false);
  const [familyMembers, setFamilyMembers] = useState<ApiFamilyMember[]>([]);
  const [familyMembersLoading, setFamilyMembersLoading] = useState(false);
  const [familyMemberError, setFamilyMemberError] = useState<string | null>(null);
  const [inviteName, setInviteName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<FamilyRole>("viewer");
  const authenticated = authUser !== null;
  const sessionToken = currentBaby?.id ?? null;
  const babies =
    families.find((family) => family.id === currentFamilyId)?.babies ?? [];
  const currentRole =
    families.find((family) => family.id === currentFamilyId)?.role ?? null;
  const canWrite = currentRole === "owner" || currentRole === "parent";

  const [activeTab, setActiveTab] = useState<MainTab>("photos");
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [photosLoading, setPhotosLoading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoMessage, setPhotoMessage] = useState<string | null>(null);
  const [dayEntries, setDayEntries] = useState<ApiDayEntry[]>([]);

  const [uploadDate, setUploadDate] = useState<string>(() => getDateKey(new Date()));
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const pendingAudioRef = useRef<Blob | null>(null);

  const signedUrlCache = useRef<Map<string, string>>(new Map());
  const photosLoadToken = useRef(0);
  const activeBabyIdRef = useRef<string | null>(null);
  activeBabyIdRef.current = currentBaby?.id ?? null;

  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerList, setViewerList] = useState<PhotoRecord[]>([]);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const currentPhoto = viewerList[viewerIndex] ?? null;

  const [reactions, setReactions] = useState<PhotoReaction[]>([]);
  const [allReactions, setAllReactions] = useState<Record<string, PhotoReaction[]>>({});
  const [allCommentCounts, setAllCommentCounts] = useState<Record<string, number>>({});
  const [reactionError, setReactionError] = useState<string | null>(null);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [reactionDetailsEmoji, setReactionDetailsEmoji] = useState<string | null>(null);

  const [comments, setComments] = useState<PhotoComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentInput, setCommentInput] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [deleteCommentId, setDeleteCommentId] = useState<string | null>(null);

  const [commentAuthorName, setCommentAuthorName] = useState<string | null>(() => initialCommentAuthorName);
  const [commentAuthorInput, setCommentAuthorInput] = useState("");
  const [commentAuthorError, setCommentAuthorError] = useState<string | null>(null);

  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryPickerOpen, setMemoryPickerOpen] = useState(false);
  const [memoryPhotoPickerLabel, setMemoryPhotoPickerLabel] = useState<string | null>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [nameDialogOpen, setNameDialogOpen] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState("");
  const [profileNameError, setProfileNameError] = useState<string | null>(null);
  const [journalOpen, setJournalOpen] = useState(false);
  const [journalDate, setJournalDate] = useState("");
  const [journalPhotoId, setJournalPhotoId] = useState<string | null>(null);
  const [journalOriginal, setJournalOriginal] = useState("");
  const [journalText, setJournalText] = useState("");
  const [journalPhase, setJournalPhase] = useState<JournalPhase>("ready");
  const [journalError, setJournalError] = useState<string | null>(null);
  const [journalReplaceConfirm, setJournalReplaceConfirm] = useState(false);
  const [journalDeleteConfirm, setJournalDeleteConfirm] = useState(false);

  useEffect(() => {
    let active = true;

    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      const callback = authCallbackRef.current;
      const resolved = resolveAuthCallback(callback, Boolean(data.session));
      if (resolved.failed) {
        authCallbackRef.current = consumeAuthCallback();
        setAuthMode("signin");
        setAuthError(
          "Kirjautumislinkki on virheellinen tai vanhentunut. Kirjaudu sisään tai pyydä uusi linkki.",
        );
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("auth_action");
        cleanUrl.hash = "";
        window.history.replaceState({}, document.title, cleanUrl.toString());
      } else if (error) {
        setAuthError(error.message);
      }
      setAuthUser(data.session?.user ?? null);
      setAuthLoading(false);
    });

    const { data: authListener } = supabase.auth.onAuthStateChange(
      (event, session) => {
        setAuthUser(session?.user ?? null);
        const callbackAction = authCallbackRef.current.action;
        if (
          event === "PASSWORD_RECOVERY" ||
          (event === "SIGNED_IN" && callbackAction)
        ) {
          setAuthMode("password");
        }
        if (event === "SIGNED_OUT") {
          setAppContext(null);
          setFamilies([]);
          setCurrentFamilyId("");
          setCurrentBaby(null);
          activeBabyIdRef.current = null;
          photosLoadToken.current += 1;
        }
        setAuthLoading(false);
      },
    );

    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, []);

  async function refreshContext() {
    if (!authUser) return;
    setContextLoading(true);
    setContextError(null);
    try {
      const context = await getAppContext();
      setAppContext(context);
      setFamilies(context.families);
      setCommentAuthorName(context.user.displayName);
      writeCommentAuthorName(context.user.displayName);

      const storedFamilyId = localStorage.getItem("imiisa_current_family_id");
      const nextFamily =
        context.families.find((family) => family.id === storedFamilyId) ??
        context.families[0] ??
        null;
      const storedBabyId = localStorage.getItem("imiisa_current_baby_id");
      const nextBaby =
        nextFamily?.babies.find((baby) => baby.id === storedBabyId) ??
        nextFamily?.babies[0] ??
        null;

      setCurrentFamilyId(nextFamily?.id ?? "");
      setCurrentBaby(nextBaby);
      setSelectedBabyId(nextBaby?.id ?? "");
      activeBabyIdRef.current = nextBaby?.id ?? null;
      photosLoadToken.current += 1;
    } catch (error) {
      handleSessionError(error);
      setContextError(
        error instanceof Error ? error.message : "Perheiden lataaminen epäonnistui.",
      );
    } finally {
      setContextLoading(false);
    }
  }

  useEffect(() => {
    if (!authUser || authMode === "password") return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshContext();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUser?.id, authMode]);

  function changeTab(tab: MainTab) {
    setActiveTab(tab);
    setProfileMenuOpen(false);
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    });
  }

  async function submitAuth() {
    setAuthSubmitting(true);
    setAuthError(null);
    setAuthMessage(null);
    try {
      if (authMode === "password") {
        if (authPassword.length < 8) {
          setAuthError("Salasanan pitää olla vähintään 8 merkkiä.");
          return;
        }
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData.session) {
          authCallbackRef.current = consumeAuthCallback();
          setAuthMode("signin");
          setAuthError(
            "Kirjautumislinkki on vanhentunut. Kirjaudu sisään tai pyydä uusi linkki.",
          );
          return;
        }
        const { error } = await supabase.auth.updateUser({ password: authPassword });
        if (error) throw error;
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("auth_action");
        cleanUrl.hash = "";
        window.history.replaceState({}, document.title, cleanUrl.toString());
        authCallbackRef.current = consumeAuthCallback();
        setAuthPassword("");
        setAuthMode("signin");
        await refreshContext();
        return;
      }

      if (!authEmail.trim()) {
        setAuthError("Anna sähköpostiosoite.");
        return;
      }
      if (authMode === "reset") {
        const { error } = await supabase.auth.resetPasswordForEmail(authEmail.trim(), {
          redirectTo: createAuthRedirectUrl(
            `${window.location.origin}/`,
            "recovery",
          ),
        });
        if (error) throw error;
        setAuthMessage("Salasanan palautuslinkki lähetettiin sähköpostiisi.");
        return;
      }
      if (!authPassword) {
        setAuthError("Anna salasana.");
        return;
      }
      if (authMode === "signup") {
        if (!authName.trim()) {
          setAuthError("Anna nimesi.");
          return;
        }
        const { data, error } = await supabase.auth.signUp({
          email: authEmail.trim(),
          password: authPassword,
          options: {
            data: { display_name: authName.trim() },
            emailRedirectTo: `${window.location.origin}/`,
          },
        });
        if (error) throw error;
        if (!data.session) {
          setAuthMessage("Vahvista sähköpostiosoitteesi viestissä olevasta linkistä.");
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: authEmail.trim(),
          password: authPassword,
        });
        if (error) throw error;
      }
      setAuthPassword("");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Kirjautuminen epäonnistui.");
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function logout() {
    const { error } = await supabase.auth.signOut();
    if (error) {
      console.error("Uloskirjautuminen epäonnistui:", error);
      const { error: localError } = await supabase.auth.signOut({ scope: "local" });
      if (localError) {
        console.error("Paikallisen istunnon tyhjennys epäonnistui:", localError);
      }
    }
    setAuthUser(null);
    setAuthMode("signin");
    setAuthEmail("");
    setAuthPassword("");
    setAuthError(null);
    setAppContext(null);
    setFamilies([]);
    setCurrentFamilyId("");
    setCurrentBaby(null);
    activeBabyIdRef.current = null;
    photosLoadToken.current += 1;
    setPhotos([]);
    setDayEntries([]);
    setAllReactions({});
    setAllCommentCounts({});
    setViewerOpen(false);
  }

  function requireSessionToken() {
    if (sessionToken) return sessionToken;
    void logout();
    throw new ImiisaApiError(401, "SESSION_REQUIRED", "Kirjaudu uudelleen sisään.");
  }

  function handleSessionError(error: unknown) {
    if (error instanceof ImiisaApiError && error.status === 401) {
      void logout();
    }
    return error;
  }

  async function createFamily() {
    const name = newFamilyName.trim();
    if (!name) return;
    setContextError(null);
    try {
      await accountRequest("create-family", { name });
      setNewFamilyName("");
      setNewFamilyDialogOpen(false);
      await refreshContext();
    } catch (error) {
      setContextError(error instanceof Error ? error.message : "Perheen luonti epäonnistui.");
    }
  }

  async function createBaby() {
    if (!currentFamilyId || !newBabyName.trim()) return;
    setContextError(null);
    try {
      await accountRequest("create-baby", {
        familyId: currentFamilyId,
        name: newBabyName,
        birthDate: newBabyBirthDate || null,
      });
      setNewBabyName("");
      setNewBabyBirthDate("");
      await refreshContext();
    } catch (error) {
      setContextError(error instanceof Error ? error.message : "Lapsen luonti epäonnistui.");
    }
  }

  function selectFamily(familyId: string) {
    const family = families.find((item) => item.id === familyId);
    const nextBaby = family?.babies[0] ?? null;
    setCurrentFamilyId(family?.id ?? "");
    setCurrentBaby(nextBaby);
    setSelectedBabyId(nextBaby?.id ?? "");
    activeBabyIdRef.current = nextBaby?.id ?? null;
    setPhotos([]);
    setDayEntries([]);
    setAllReactions({});
    setAllCommentCounts({});
    setComments([]);
    setReactions([]);
    signedUrlCache.current.clear();
    setViewerOpen(false);
    localStorage.setItem("imiisa_current_family_id", family?.id ?? "");
    if (nextBaby) localStorage.setItem("imiisa_current_baby_id", nextBaby.id);
  }

  function selectBaby(babyId: string) {
    const baby = babies.find((item) => item.id === babyId) ?? null;
    setSelectedBabyId(baby?.id ?? "");
    setCurrentBaby(baby);
    activeBabyIdRef.current = baby?.id ?? null;
    photosLoadToken.current += 1;
    setPhotos([]);
    setDayEntries([]);
    setAllReactions({});
    setAllCommentCounts({});
    setComments([]);
    setReactions([]);
    signedUrlCache.current.clear();
    setViewerOpen(false);
    if (baby) localStorage.setItem("imiisa_current_baby_id", baby.id);
  }

  async function loadFamilyMembers() {
    if (!currentFamilyId) return;
    setFamilyMembersLoading(true);
    setFamilyMemberError(null);
    try {
      const members = await accountRequest<ApiFamilyMember[]>(
        "list-family-members",
        { familyId: currentFamilyId },
      );
      setFamilyMembers(members);
    } catch (error) {
      setFamilyMemberError(
        error instanceof Error ? error.message : "Perheen jäsenten lataaminen epäonnistui.",
      );
    } finally {
      setFamilyMembersLoading(false);
    }
  }

  async function inviteFamilyMember() {
    if (!currentFamilyId || !inviteName.trim() || !inviteEmail.trim()) return;
    setFamilyMemberError(null);
    try {
      await accountRequest("invite-family-member", {
        familyId: currentFamilyId,
        name: inviteName,
        email: inviteEmail,
        role: inviteRole,
      });
      setInviteName("");
      setInviteEmail("");
      setInviteRole("viewer");
      await loadFamilyMembers();
    } catch (error) {
      setFamilyMemberError(error instanceof Error ? error.message : "Kutsun lähettäminen epäonnistui.");
    }
  }

  async function updateFamilyMember(memberId: string, role: FamilyRole) {
    setFamilyMemberError(null);
    try {
      await accountRequest("update-family-member", {
        familyId: currentFamilyId,
        memberId,
        role,
      });
      const changedSelf = familyMembers.find(
        (member) => member.id === memberId && member.user_id === appContext?.user.id,
      );
      if (changedSelf && role !== "owner") {
        setFamilyDialogOpen(false);
        await refreshContext();
        return;
      }
      await loadFamilyMembers();
    } catch (error) {
      setFamilyMemberError(error instanceof Error ? error.message : "Roolin muuttaminen epäonnistui.");
    }
  }

  async function removeFamilyMember(memberId: string) {
    setFamilyMemberError(null);
    try {
      await accountRequest("remove-family-member", {
        familyId: currentFamilyId,
        memberId,
      });
      await loadFamilyMembers();
    } catch (error) {
      setFamilyMemberError(error instanceof Error ? error.message : "Jäsenen poistaminen epäonnistui.");
    }
  }

  async function loadDayEntries() {
    const babyId = sessionToken;
    if (!babyId) return;
    try {
      const entries = await protectedRequest<ApiDayEntry[]>(babyId, "list-day-entries");
      if (activeBabyIdRef.current !== babyId) return;
      setDayEntries(entries);
    } catch (error) {
      handleSessionError(error);
      console.error("Päivämerkintöjen lataus epäonnistui:", error);
    }
  }

  function stopMediaStream() {
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    mediaRecorderRef.current = null;
  }

  function openJournal(date: string, photoId: string | null) {
    const existing = dayEntries.find((entry) => entry.entry_date === date);
    setJournalDate(date);
    setJournalPhotoId(existing?.photo_id ?? photoId);
    setJournalOriginal(existing?.original_transcript ?? "");
    setJournalText(existing?.entry_text ?? "");
    setJournalPhase(existing ? "review" : "ready");
    setJournalError(null);
    setJournalReplaceConfirm(false);
    setJournalDeleteConfirm(false);
    pendingAudioRef.current = null;
    setJournalOpen(true);
  }

  function closeJournal() {
    if (["recording", "transcribing", "processing", "saving"].includes(journalPhase)) return;
    stopMediaStream();
    audioChunksRef.current = [];
    pendingAudioRef.current = null;
    setJournalOpen(false);
    setJournalError(null);
  }

  async function transcribePendingAudio(blob: Blob) {
    if (!sessionToken) return;
    pendingAudioRef.current = blob;
    setJournalPhase("transcribing");
    setJournalError(null);
    try {
      const result = await transcribeDiaryAudio(sessionToken, blob);
      setJournalOriginal(result.transcript);
      pendingAudioRef.current = null;
      setJournalPhase("processing");
      await summarizeJournalText(result.transcript);
    } catch (error) {
      handleSessionError(error);
      setJournalPhase("ready");
      if (error instanceof ImiisaApiError && error.code === "UNKNOWN_OPERATION") {
        setJournalError("Päiväkirjan puheentunnistus ei ole vielä käytössä julkaistussa Edge Functionissa.");
      } else {
        setJournalError(
          error instanceof ImiisaApiError
            ? error.message
            : "Sanelun muuttaminen tekstiksi epäonnistui. Tarkista yhteys ja yritä uudelleen."
        );
      }
    }
  }

  async function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setJournalError("Tämä selain ei tue äänitallennusta.");
      return;
    }
    setJournalError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
        .find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        stopMediaStream();
        setJournalPhase("ready");
        setJournalError("Sanelu keskeytyi. Äänitiedostoja ei tallennettu pysyvästi.");
      };
      recorder.onstop = () => {
        const type = recorder.mimeType || audioChunksRef.current[0]?.type || "audio/webm";
        const blob = new Blob(audioChunksRef.current, { type });
        stopMediaStream();
        audioChunksRef.current = [];
        if (blob.size === 0) {
          setJournalPhase("ready");
          setJournalError("Sanelusta ei saatu ääntä. Yritä uudelleen.");
          return;
        }
        void transcribePendingAudio(blob);
      };
      recorder.start();
      setJournalPhase("recording");
    } catch (error) {
      stopMediaStream();
      setJournalPhase("ready");
      setJournalError(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Mikrofonin käyttöoikeus tarvitaan saneluun."
          : "Mikrofoni ei ole käytettävissä."
      );
    }
  }

  function stopRecording() {
    if (mediaRecorderRef.current?.state === "recording") {
      mediaRecorderRef.current.stop();
    }
  }

  async function summarizeJournalText(transcript = journalOriginal) {
    if (!sessionToken || !transcript.trim()) return;
    setJournalPhase("processing");
    setJournalError(null);
    try {
      const result = await protectedRequest<{ entryText: string }>(
        sessionToken,
        "summarize-day-entry",
        { originalTranscript: transcript },
      );
      setJournalText(result.entryText);
      setJournalPhase("review");
    } catch (error) {
      handleSessionError(error);
      setJournalPhase("review");
      setJournalError("Tiivistys epäonnistui. Alkuperäinen teksti on säilytetty; voit muokata tai yrittää uudelleen.");
    }
  }

  async function saveJournalEntry() {
    if (!sessionToken || !journalDate || !journalOriginal.trim() || !journalText.trim()) return;
    const existing = dayEntries.find((entry) => entry.entry_date === journalDate);
    if (existing && !journalReplaceConfirm) {
      setJournalReplaceConfirm(true);
      return;
    }
    setJournalPhase("saving");
    setJournalError(null);
    try {
      const saved = await protectedRequest<ApiDayEntry>(sessionToken, "save-day-entry", {
        entryDate: journalDate,
        photoId: journalPhotoId,
        originalTranscript: journalOriginal,
        entryText: journalText,
        replaceExisting: Boolean(existing),
      });
      setDayEntries((current) => [
        saved,
        ...current.filter((entry) => entry.entry_date !== saved.entry_date),
      ]);
      setJournalPhase("saved");
      setJournalReplaceConfirm(false);
    } catch (error) {
      handleSessionError(error);
      setJournalPhase("review");
      setJournalError("Päivämerkinnän tallennus epäonnistui. Tekstisi on edelleen näkyvissä.");
    }
  }

  async function deleteJournalEntry() {
    if (!sessionToken) return;
    const existing = dayEntries.find((entry) => entry.entry_date === journalDate);
    if (!existing) return;
    if (!journalDeleteConfirm) {
      setJournalDeleteConfirm(true);
      return;
    }
    setJournalPhase("saving");
    setJournalError(null);
    try {
      await protectedRequest(sessionToken, "delete-day-entry", { entryId: existing.id });
      setDayEntries((current) => current.filter((entry) => entry.id !== existing.id));
      setJournalOpen(false);
      setJournalDeleteConfirm(false);
    } catch (error) {
      handleSessionError(error);
      setJournalPhase("review");
      setJournalDeleteConfirm(false);
      setJournalError("Päivämerkinnän poisto epäonnistui.");
    }
  }

  function openNameDialog() {
    setProfileMenuOpen(false);
    setProfileNameInput(commentAuthorName ?? "");
    setProfileNameError(null);
    setNameDialogOpen(true);
  }

  async function saveCommentAuthorName() {
    const nextName = profileNameInput.trim();
    if (!nextName) {
      setProfileNameError("Nimi ei voi olla tyhjä.");
      return;
    }
    try {
      await accountRequest("update-profile", { displayName: nextName });
      writeCommentAuthorName(nextName);
      setCommentAuthorName(nextName);
      setAppContext((current) => current
        ? { ...current, user: { ...current.user, displayName: nextName } }
        : current);
      setCommentAuthorError(null);
      setProfileNameError(null);
      setNameDialogOpen(false);
    } catch (error) {
      setProfileNameError(
        error instanceof Error ? error.message : "Nimen tallentaminen epäonnistui.",
      );
    }
  }

  function mergePhotoUrls(photoId: string, urls: { thumb?: string | null; full?: string | null }) {
    if (!urls.thumb && !urls.full) return;
    setPhotos((prev) =>
      prev.map((photo) =>
        photo.id === photoId
          ? {
              ...photo,
              photo_thumb_url: urls.thumb ?? photo.photo_thumb_url,
              photo_full_url: urls.full ?? photo.photo_full_url,
            }
          : photo
      )
    );
    setViewerList((prev) =>
      prev.map((photo) =>
        photo.id === photoId
          ? {
              ...photo,
              photo_thumb_url: urls.thumb ?? photo.photo_thumb_url,
              photo_full_url: urls.full ?? photo.photo_full_url,
            }
          : photo
      )
    );
  }

  async function getSignedUrlForPhoto(photo: PhotoRecord, variant: SignedUrlVariant) {
    const key = getSignedUrlCacheKey(photo.photo_path, variant);
    const cached = signedUrlCache.current.get(key);
    if (cached) return cached;

    try {
      const result = await protectedRequest<{ url: string }>(requireSessionToken(), "photo-url", {
        photoId: photo.id,
        variant,
      });
      signedUrlCache.current.set(key, result.url);
      window.setTimeout(() => {
        if (signedUrlCache.current.get(key) === result.url) signedUrlCache.current.delete(key);
      }, SIGNED_URL_TTL_SECONDS * 1000);
      return result.url;
    } catch (error) {
      handleSessionError(error);
      console.error("signed url error", error);
      return cached ?? null;
    }
  }

  async function hydrateThumbnailUrls(loadToken: number, rows: PhotoRecord[]) {
    const pending = rows.filter((row) => !row.photo_thumb_url);
    const chunkSize = 10;

    for (let i = 0; i < pending.length; i += chunkSize) {
      if (photosLoadToken.current !== loadToken) return;
      const chunk = pending.slice(i, i + chunkSize);
      const signedChunk = await Promise.all(
        chunk.map(async (row) => ({
          id: row.id,
          url: await getSignedUrlForPhoto(row, "thumb"),
        }))
      );
      if (photosLoadToken.current !== loadToken) return;
      signedChunk.forEach((entry) => {
        if (entry.url) mergePhotoUrls(entry.id, { thumb: entry.url });
      });
    }
  }

  async function ensureViewerFullUrl(photo: PhotoRecord) {
    if (photo.photo_full_url) return;
    const fullUrl = await getSignedUrlForPhoto(photo, "full");
    if (!fullUrl) return;
    mergePhotoUrls(photo.id, { full: fullUrl });
  }

  async function loadAllReactions(photoIds: string[]) {
    if (!sessionToken || photoIds.length === 0) {
      setAllReactions({});
      return;
    }
    try {
      const babyId = sessionToken;
      const rows = await protectedRequest<ApiReaction[]>(babyId, "list-reactions", { photoIds });
      if (activeBabyIdRef.current !== babyId) return;
      const map: Record<string, PhotoReaction[]> = {};
      photoIds.forEach((id) => {
        map[id] = [];
      });
      rows.forEach((reaction) => {
        if (!map[reaction.photo_id]) map[reaction.photo_id] = [];
        map[reaction.photo_id].push(reaction);
      });
      setAllReactions(map);
    } catch (error) {
      handleSessionError(error);
      console.error("loadAllReactions error:", error);
    }
  }

  async function loadAllCommentCounts(photoIds: string[]) {
    if (!sessionToken || photoIds.length === 0) {
      setAllCommentCounts({});
      return;
    }

    try {
      const babyId = sessionToken;
      const counts = await protectedRequest<Record<string, number>>(babyId, "comment-counts", { photoIds });
      if (activeBabyIdRef.current !== babyId) return;
      setAllCommentCounts(counts);
    } catch (error) {
      handleSessionError(error);
      console.error("loadAllCommentCounts error:", error);
    }
  }

  async function loadAllPhotos() {
    const babyId = sessionToken;
    if (!babyId) return;
    const loadToken = ++photosLoadToken.current;
    setPhotosLoading(true);
    setPhotoError(null);
    try {
      const rows = await protectedRequest<ApiPhoto[]>(babyId, "list-photos");
      if (rows.length === 0) {
        setPhotos([]);
        setAllReactions({});
        setAllCommentCounts({});
        return;
      }

      const mapped: PhotoRecord[] = rows.map((r) => {
        const path = String(r.photo_path ?? "");
        return {
          id: String(r.id),
          photo_date: String(r.photo_date),
          photo_path: path,
          photo_thumb_url: readCachedSignedUrl(signedUrlCache.current, path, "thumb") ?? undefined,
          photo_full_url: readCachedSignedUrl(signedUrlCache.current, path, "full") ?? undefined,
          is_favorite: Boolean(r.is_favorite),
          memory_caption: typeof r.memory_caption === "string" ? r.memory_caption : null,
        };
      });

      const firstBatch = mapped.slice(0, 8).filter((row) => !row.photo_thumb_url);
      if (firstBatch.length > 0) {
        const signedFirstBatch = await Promise.all(
          firstBatch.map(async (row) => ({
            id: row.id,
            url: await getSignedUrlForPhoto(row, "thumb"),
          }))
        );
        signedFirstBatch.forEach((entry) => {
          if (!entry.url) return;
          const target = mapped.find((row) => row.id === entry.id);
          if (target) target.photo_thumb_url = entry.url;
        });
      }

      if (photosLoadToken.current !== loadToken) return;
      setPhotos(mapped);
      const photoIds = mapped.map((p) => p.id);
      void hydrateThumbnailUrls(loadToken, mapped);
      void loadAllReactions(photoIds);
      void loadAllCommentCounts(photoIds);
    } catch (error) {
      handleSessionError(error);
      if (photosLoadToken.current !== loadToken || activeBabyIdRef.current !== babyId) return;
      console.error("loadAllPhotos failed", error);
      setPhotos([]);
      setPhotoError("Kuvien lataus epäonnistui.");
    } finally {
      if (photosLoadToken.current === loadToken) {
        setPhotosLoading(false);
      }
    }
  }

  useEffect(() => {
    if (!authenticated || !sessionToken) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadAllPhotos();
    void loadDayEntries();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, sessionToken]);

  useEffect(() => {
    return () => stopMediaStream();
  }, []);

  useEffect(() => {
    if (!viewerOpen) return;
    const scrollY = window.scrollY;
    const body = document.body;
    const root = document.documentElement;
    const previousBodyOverflow = body.style.overflow;
    const previousBodyPosition = body.style.position;
    const previousBodyTop = body.style.top;
    const previousBodyWidth = body.style.width;
    const previousRootOverflow = root.style.overflow;

    root.style.overflow = "hidden";
    body.style.overflow = "hidden";
    body.style.position = "fixed";
    body.style.top = `-${scrollY}px`;
    body.style.width = "100%";

    return () => {
      root.style.overflow = previousRootOverflow;
      body.style.overflow = previousBodyOverflow;
      body.style.position = previousBodyPosition;
      body.style.top = previousBodyTop;
      body.style.width = previousBodyWidth;
      window.scrollTo(0, scrollY);
    };
  }, [viewerOpen]);

  useEffect(() => {
    if (!viewerOpen) return;
    const vv = window.visualViewport;
    if (!vv) return;
    // When the iOS keyboard resizes the visual viewport, keep the focused field visible
    const keepFocusedVisible = () => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    };
    vv.addEventListener("resize", keepFocusedVisible);
    return () => vv.removeEventListener("resize", keepFocusedVisible);
  }, [viewerOpen]);

  async function loadReactions(photoId: string): Promise<PhotoReaction[]> {
    const babyId = sessionToken;
    if (!babyId) return [];
    try {
      const fresh = await protectedRequest<ApiReaction[]>(babyId, "list-reactions", { photoIds: [photoId] });
      if (activeBabyIdRef.current !== babyId) return [];
      setReactions(fresh);
      return fresh;
    } catch (error) {
      handleSessionError(error);
      console.error("loadReactions error:", error);
      return [];
    }
  }

  async function toggleReaction(photoId: string, emoji: string) {
    if (!sessionToken) return;
    setReactionError(null);
    try {
      const fresh = await protectedRequest<ApiReaction[]>(sessionToken, "toggle-reaction", { photoId, emoji });
      setReactions(fresh);
      setAllReactions((prev) => ({ ...prev, [photoId]: fresh }));
    } catch (error) {
      handleSessionError(error);
      console.error("toggleReaction error:", error);
      setReactionError("Reaktiota ei voitu käsitellä.");
    }
  }

  async function loadComments(photoId: string) {
    const babyId = sessionToken;
    if (!babyId) return;
    setCommentsLoading(true);
    setCommentError(null);
    try {
      const loaded = await protectedRequest<ApiComment[]>(babyId, "list-comments", { photoId });
      if (activeBabyIdRef.current !== babyId) return;
      setComments(loaded);
      setAllCommentCounts((prev) => ({ ...prev, [photoId]: loaded.length }));
    } catch (error) {
      handleSessionError(error);
      console.error("loadComments error:", error);
      setCommentError("Kommentteja ei voitu ladata.");
      setComments([]);
    } finally {
      setCommentsLoading(false);
    }
  }

  function submitCommentAuthorName() {
    const name = commentAuthorInput.trim();
    if (!name) {
      setCommentAuthorError("Anna nimi ennen kommentointia.");
      return;
    }
    writeCommentAuthorName(name);
    setCommentAuthorName(name);
    setCommentAuthorInput("");
    setCommentAuthorError(null);
    setCommentError(null);
  }

  async function submitComment(photoId: string) {
    const body = commentInput.trim();
    if (!sessionToken || !body) return;
    setCommentError(null);
    setCommentAuthorError(null);

    try {
      await protectedRequest<ApiComment>(sessionToken, "add-comment", {
        photoId,
        body,
      });
      setCommentInput("");
      await loadComments(photoId);
    } catch (error) {
      handleSessionError(error);
      console.error("submitComment error:", error);
      setCommentError(getCommentFailureMessage(toErrorShape(error), "insert"));
    }
  }

  async function updateComment(commentId: string, photoId: string, newBody: string) {
    const body = newBody.trim();
    if (!sessionToken || !body) return;
    setCommentError(null);
    try {
      await protectedRequest<ApiComment>(sessionToken, "update-comment", { commentId, photoId, body });
      setEditingCommentId(null);
      setEditingBody("");
      await loadComments(photoId);
    } catch (error) {
      handleSessionError(error);
      console.error("updateComment error:", error);
      setCommentError(getCommentFailureMessage(toErrorShape(error), "update"));
    }
  }

  async function deleteComment(commentId: string, photoId: string) {
    if (!sessionToken) return;
    setCommentError(null);
    try {
      await protectedRequest(sessionToken, "delete-comment", { commentId, photoId });
      setDeleteCommentId(null);
      await loadComments(photoId);
    } catch (error) {
      handleSessionError(error);
      console.error("deleteComment error:", error);
      setCommentError(getCommentFailureMessage(toErrorShape(error), "delete"));
    }
  }

  async function uploadPhotoForDate(file: File, dateKey: string) {
    if (!sessionToken) {
      setPhotoError("Vauvan tunniste puuttuu. Kirjaudu uudelleen.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
      setPhotoError("Valitse kuvalle kelvollinen päivämäärä.");
      return;
    }

    setPhotoError(null);
    setPhotoMessage("Ladataan...");
    try {
      const data = await uploadPhoto(sessionToken, dateKey, file);
      const fresh: PhotoRecord = {
        id: data.id,
        photo_date: dateKey,
        photo_path: data.photo_path,
        photo_thumb_url: undefined,
        photo_full_url: undefined,
        is_favorite: data.is_favorite,
        memory_caption: data.memory_caption,
      };
      fresh.photo_thumb_url = await getSignedUrlForPhoto(fresh, "thumb") ?? undefined;

      setPhotos((prev) => {
        const withoutSameDate = prev.filter((p) => p.photo_date !== dateKey);
        return [fresh, ...withoutSameDate].sort((a, b) => b.photo_date.localeCompare(a.photo_date));
      });
      setPhotoMessage("Kuva tallennettu");
      await loadAllPhotos();
    } catch (error) {
      handleSessionError(error);
      console.error("upload photo failed", error);
      setPhotoError("Kuvan tallennus epäonnistui. Yritä uudelleen.");
      setPhotoMessage(null);
    }
  }

  async function deletePhoto(photo: PhotoRecord) {
    if (!sessionToken) return;
    setPhotoError(null);

    try {
      await protectedRequest(sessionToken, "delete-photo", { photoId: photo.id });
      setPhotos((prev) => prev.filter((p) => p.id !== photo.id));
      setAllReactions((prev) => {
        const next = { ...prev };
        delete next[photo.id];
        return next;
      });
      setAllCommentCounts((prev) => {
        const next = { ...prev };
        delete next[photo.id];
        return next;
      });
      setViewerOpen(false);
      setDeleteConfirmOpen(false);
      setPhotoMessage("Kuva poistettu");
    } catch (error) {
      handleSessionError(error);
      console.error("delete photo failed", error);
      setPhotoError("Kuvan poisto epäonnistui.");
    }
  }

  async function toggleFavorite(photo: PhotoRecord) {
    if (!sessionToken) return;
    setPhotoError(null);
    const nextValue = !photo.is_favorite;
    try {
      await protectedRequest(sessionToken, "set-favorite", { photoId: photo.id, value: nextValue });
      setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, is_favorite: nextValue } : p)));
      setViewerList((prev) => prev.map((p) => (p.id === photo.id ? { ...p, is_favorite: nextValue } : p)));
    } catch (error) {
      handleSessionError(error);
      console.error("toggleFavorite error", error);
      setPhotoError(getPhotoFeatureFailureMessage(toErrorShape(error), "favorite"));
    }
  }

  async function selectMemory(photo: PhotoRecord, memoryLabel: string | null): Promise<boolean> {
    if (!sessionToken) return false;
    setPhotoError(null);
    setMemorySaving(true);

    try {
      await protectedRequest(sessionToken, "set-memory", { photoId: photo.id, memoryLabel });
      setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, memory_caption: memoryLabel } : p)));
      setViewerList((prev) => prev.map((p) => (p.id === photo.id ? { ...p, memory_caption: memoryLabel } : p)));
      setMemoryPickerOpen(false);
      return true;
    } catch (error) {
      handleSessionError(error);
      console.error("saveMemory error", error);
      setPhotoError(getPhotoFeatureFailureMessage(toErrorShape(error), "memory"));
      return false;
    } finally {
      setMemorySaving(false);
    }
  }

  function prepareViewerForPhoto(photo: PhotoRecord) {
    setDeleteConfirmOpen(false);
    setMemoryPickerOpen(false);
    setEditingCommentId(null);
    setDeleteCommentId(null);
    setCommentError(null);
    setReactionError(null);
    setReactionPickerOpen(false);
    setReactionDetailsEmoji(null);
    void ensureViewerFullUrl(photo);
    void loadComments(photo.id);
    void loadReactions(photo.id);
  }

  function openViewer(list: PhotoRecord[], index: number) {
    if (list.length === 0 || index < 0 || index >= list.length) return;
    const target = list[index];
    setViewerList(list);
    setViewerIndex(index);
    setViewerOpen(true);
    const prev = list[index - 1];
    const next = list[index + 1];
    if (prev) void ensureViewerFullUrl(prev);
    if (next) void ensureViewerFullUrl(next);
    prepareViewerForPhoto(target);
  }

  function onPickFile() {
    fileInputRef.current?.click();
  }

  async function onFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!uploadDate) {
      setPhotoError("Valitse päivämäärä ennen kuvan lisäämistä.");
      e.target.value = "";
      return;
    }
    await uploadPhotoForDate(file, uploadDate);
    e.target.value = "";
  }

  const favoritePhotos = useMemo(() => photos.filter((p) => p.is_favorite), [photos]);
  const activePhotos = activeTab === "favorites" ? favoritePhotos : photos;
  const memoryTagOptions = useMemo(() => {
    const dynamicExisting = photos
      .map((photo) => (photo.memory_caption ?? "").trim())
      .filter((label) => label.length > 0 && !MEMORY_LABEL_SET.has(label))
      .filter((label, index, list) => list.indexOf(label) === index);
    return [...MEMORY_TAGS, ...dynamicExisting];
  }, [photos]);
  const memoryTagSet = useMemo(() => new Set(memoryTagOptions), [memoryTagOptions]);
  const memoryEntries = useMemo(() => {
    const entries = memoryTagOptions.map((label, index) => ({
      key: label,
      label,
      index,
      photos: photos
        .filter((photo) => photo.memory_caption === label)
        .sort((a, b) => b.photo_date.localeCompare(a.photo_date)),
    }));
    return [...entries].sort((a, b) => {
      const aHasPhotos = a.photos.length > 0;
      const bHasPhotos = b.photos.length > 0;
      if (aHasPhotos !== bHasPhotos) return aHasPhotos ? -1 : 1;
      return a.index - b.index;
    });
  }, [memoryTagOptions, photos]);

  const groupedPhotos = useMemo(() => {
    const groups: Array<{ key: string; label: string; photos: PhotoRecord[]; journalEntries: ApiDayEntry[] }> = [];
    const map = new Map<string, PhotoRecord[]>();
    const entryMap = new Map<string, ApiDayEntry[]>();

    activePhotos.forEach((photo) => {
      const key = photo.photo_date.slice(0, 7);
      const arr = map.get(key) ?? [];
      arr.push(photo);
      map.set(key, arr);
    });

    if (activeTab === "photos") {
      dayEntries
        .filter((entry) => !photos.some((photo) => photo.photo_date === entry.entry_date))
        .forEach((entry) => {
          const key = entry.entry_date.slice(0, 7);
          const entries = entryMap.get(key) ?? [];
          entries.push(entry);
          entryMap.set(key, entries);
        });
    }

    Array.from(new Set([...map.keys(), ...entryMap.keys()]))
      .map((key) => [key, map.get(key) ?? []] as const)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .forEach(([key, group]) => {
        groups.push({
          key,
          label: formatMonthLabel(`${key}-01`),
          photos: group.sort((a, b) => b.photo_date.localeCompare(a.photo_date)),
          journalEntries: (entryMap.get(key) ?? []).sort((a, b) => b.entry_date.localeCompare(a.entry_date)),
        });
      });

    return groups;
  }, [activePhotos, activeTab, dayEntries, photos]);

  function renderGallery() {
    if (photosLoading) return <div className="empty-state">Ladataan kuvia…</div>;
    if (activeTab === "memories") {
      const mappedCount = memoryEntries.filter((entry) => entry.photos.length > 0).length;
      const mappedPhotoCount = memoryEntries.reduce((total, entry) => total + entry.photos.length, 0);

      return (
        <div className="gallery-sections">
          <section className="month-section memories-intro">
            <header className="month-header memories-header">
              <h2>Muistot</h2>
              <span>
                {mappedCount} muistoa, {mappedPhotoCount} kuvaa
              </span>
            </header>
            <div className="memory-cards-grid">
              {memoryEntries.map((entry) => {
                const hasPhotos = entry.photos.length > 0;
                const previewPhotos = entry.photos.slice(0, 3);
                return (
                  <button
                    key={entry.key}
                    className={`memory-card ${hasPhotos ? "filled" : "empty"}`}
                    onClick={() => {
                      if (!canWrite && hasPhotos) {
                        openViewer(entry.photos, 0);
                        return;
                      }
                      setPhotoError(null);
                      if (canWrite) setMemoryPhotoPickerLabel(entry.label);
                    }}
                    disabled={!canWrite && !hasPhotos}
                  >
                    {hasPhotos ? (
                      <div className={`memory-card-preview count-${previewPhotos.length}`}>
                        {previewPhotos.map((photo) =>
                          photo.photo_thumb_url ? (
                            <img
                              key={photo.id}
                              src={photo.photo_thumb_url}
                              alt={formatPhotoDate(photo.photo_date)}
                              loading="lazy"
                              decoding="async"
                            />
                          ) : (
                            <div key={photo.id} className="memory-card-preview-placeholder" />
                          )
                        )}
                      </div>
                    ) : (
                      <div className="memory-card-empty-icon" aria-hidden="true">
                        📷
                      </div>
                    )}
                    <div className="memory-card-label">{entry.label}</div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      );
    }

    if (groupedPhotos.length === 0) {
      const emptyText =
        activeTab === "photos"
          ? "Ei kuvia vielä"
          : activeTab === "favorites"
            ? "Ei suosikkeja vielä"
            : "Ei muistoja vielä";
      const hintText =
        activeTab === "photos"
          ? "Lisää ensimmäinen kuva päiväkirjaan."
          : activeTab === "favorites"
            ? "Merkitse kuvia suosikiksi sydänpainikkeella."
            : "Lisää kuvaan lyhyt kuvateksti muistoksi.";
      return (
        <div className="empty-state">
          <div className="empty-title">{emptyText}</div>
          <div className="empty-text">{hintText}</div>
        </div>
      );
    }

    return (
      <div className="gallery-sections">
        {groupedPhotos.map((section) => (
          <section key={section.key} className="month-section">
            <header className="month-header">
              <h2>{section.label}</h2>
              <span>
                {section.photos.length} kuvaa
                {section.journalEntries.length > 0 ? `, ${section.journalEntries.length} merkintää` : ""}
              </span>
            </header>
            <div className="photo-grid">
              {section.journalEntries.map((entry) => (
                <button
                  key={entry.id}
                  className="photo-card journal-only-card"
                  onClick={() => openJournal(entry.entry_date, entry.photo_id)}
                >
                  <div className="journal-only-icon" aria-hidden="true">✦</div>
                  <div className="journal-only-text">{entry.entry_text}</div>
                  <div className="photo-meta">
                    <span>{formatPhotoDate(entry.entry_date)}</span>
                    <span className="photo-memory-label">Päivämerkintä</span>
                  </div>
                </button>
              ))}
              {section.photos.map((photo) => {
                const reactionsForPhoto = allReactions[photo.id] ?? [];
                const commentCount = allCommentCounts[photo.id] ?? 0;
                const journalEntry = dayEntries.find((entry) => entry.entry_date === photo.photo_date);
                const indexInActive = activePhotos.findIndex((p) => p.id === photo.id);
                const reactionBadges = REACTION_EMOJIS.map((emoji) => {
                  const count = reactionsForPhoto.filter((reaction) => reaction.emoji === emoji).length;
                  if (count === 0) return null;
                  return (
                    <span key={emoji} className="badge">
                      {emoji} {count}
                    </span>
                  );
                }).filter(Boolean);
                return (
                  <button
                    key={photo.id}
                    className="photo-card"
                    onClick={() => openViewer(activePhotos, indexInActive)}
                  >
                    {canWrite ? (
                      <span
                        className={`favorite-badge ${photo.is_favorite ? "active" : ""}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleFavorite(photo);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            void toggleFavorite(photo);
                          }
                        }}
                        role="button"
                        tabIndex={0}
                        aria-label={photo.is_favorite ? "Poista suosikeista" : "Lisää suosikiksi"}
                      >
                        {photo.is_favorite ? "❤️" : "♡"}
                      </span>
                    ) : photo.is_favorite ? (
                      <span className="favorite-badge active" aria-label="Suosikki">❤️</span>
                    ) : null}
                    {photo.photo_thumb_url ? (
                      <img src={photo.photo_thumb_url} alt={formatPhotoDate(photo.photo_date)} loading="lazy" decoding="async" />
                    ) : (
                      <div className="photo-placeholder">Ladataan…</div>
                    )}
                    {reactionBadges.length > 0 && (
                      <div className="photo-badges overlay">
                        {reactionBadges}
                      </div>
                    )}
                    {commentCount > 0 && (
                      <span className="badge photo-comment-badge" aria-label={`${commentCount} kommenttia`}>
                        💬 {commentCount}
                      </span>
                    )}
                    {journalEntry && (
                      <div className="journal-photo-badge" aria-label="Päivämerkintä tallennettu">
                        ✦
                      </div>
                    )}
                    <div className="photo-meta">
                      <span>{formatPhotoDate(photo.photo_date)}</span>
                      {(photo.memory_caption ?? "").trim() && <span className="photo-memory-label">{photo.memory_caption}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    );
  }

  if (authLoading) {
    return (
      <div className="app-shell lock-shell">
        <div className="lock-card">
          <h1>iMiisa</h1>
          <p>Ladataan turvallista istuntoa…</p>
        </div>
      </div>
    );
  }

  if (authMode === "password" && authenticated) {
    return (
      <div className="app-shell lock-shell">
        <div className="lock-card">
          <h1>Aseta salasana</h1>
          <p>Viimeistele kirjautumislinkki asettamalla itsellesi salasana.</p>
          <label className="field-label">Uusi salasana</label>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={authPassword}
            onChange={(event) => {
              setAuthPassword(event.target.value);
              setAuthError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submitAuth();
            }}
          />
          {authError && <div className="error-text">{authError}</div>}
          <button className="primary-btn" onClick={() => void submitAuth()} disabled={authSubmitting}>
            {authSubmitting ? "Tallennetaan…" : "Tallenna salasana"}
          </button>
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="app-shell lock-shell">
        <div className="lock-card">
          <img
            src="/avatar.jpg"
            alt="Miisa"
            className="brand-avatar"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).src = "/avatar.svg";
            }}
          />
          <h1>iMiisa</h1>
          <p>Perheen päiväkirja</p>

          {authMode === "signup" && (
            <>
              <label className="field-label">Nimi</label>
              <input
                className="input"
                autoComplete="name"
                value={authName}
                onChange={(event) => setAuthName(event.target.value)}
              />
            </>
          )}

          <label className="field-label">Sähköposti</label>
          <input
            className="input"
            type="email"
            autoComplete="email"
            value={authEmail}
            onChange={(event) => {
              setAuthEmail(event.target.value);
              setAuthError(null);
            }}
          />

          {authMode !== "reset" && (
            <>
              <label className="field-label">Salasana</label>
              <input
                className="input"
                type="password"
                autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                value={authPassword}
                onChange={(event) => {
                  setAuthPassword(event.target.value);
                  setAuthError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submitAuth();
                }}
              />
            </>
          )}

          {authError && <div className="error-text">{authError}</div>}
          {authMessage && <div className="success-text">{authMessage}</div>}

          <button className="primary-btn" onClick={() => void submitAuth()} disabled={authSubmitting}>
            {authSubmitting
              ? "Odota…"
              : authMode === "signup"
                ? "Rekisteröidy"
                : authMode === "reset"
                  ? "Lähetä palautuslinkki"
                  : "Kirjaudu sisään"}
          </button>
          <div className="auth-links">
            <button
              className="text-btn"
              onClick={() => {
                setAuthMode(authMode === "signup" ? "signin" : "signup");
                setAuthError(null);
                setAuthMessage(null);
              }}
            >
              {authMode === "signup" ? "Minulla on jo tili" : "Luo käyttäjätili"}
            </button>
            {authMode !== "signup" && (
              <button
                className="text-btn"
                onClick={() => {
                  setAuthMode(authMode === "reset" ? "signin" : "reset");
                  setAuthError(null);
                  setAuthMessage(null);
                }}
              >
                {authMode === "reset" ? "Takaisin kirjautumiseen" : "Unohditko salasanan?"}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (contextLoading && !appContext) {
    return (
      <div className="app-shell lock-shell">
        <div className="lock-card">
          <h1>iMiisa</h1>
          <p>Ladataan perheitä…</p>
        </div>
      </div>
    );
  }

  if (families.length === 0) {
    return (
      <div className="app-shell lock-shell">
        <div className="lock-card">
          <h1>Tervetuloa iMiisaan</h1>
          <p>Luo oma perhe tai pyydä perheen Owneria kutsumaan sinut.</p>
          <label className="field-label">Perheen nimi</label>
          <input
            className="input"
            value={newFamilyName}
            onChange={(event) => setNewFamilyName(event.target.value)}
          />
          {contextError && <div className="error-text">{contextError}</div>}
          <button className="primary-btn" onClick={() => void createFamily()} disabled={!newFamilyName.trim()}>
            Luo perhe
          </button>
          <button className="text-btn" onClick={() => void logout()}>Kirjaudu ulos</button>
        </div>
      </div>
    );
  }

  if (!currentBaby) {
    return (
      <div className="app-shell lock-shell">
        <div className="lock-card">
          <h1>{families.find((family) => family.id === currentFamilyId)?.name}</h1>
          <p>Perheessä ei ole vielä vauvoja.</p>
          {currentRole === "owner" ? (
            <>
              <label className="field-label">Lapsen nimi</label>
              <input
                className="input"
                value={newBabyName}
                onChange={(event) => setNewBabyName(event.target.value)}
              />
              <label className="field-label">Syntymäpäivä</label>
              <input
                className="input"
                type="date"
                value={newBabyBirthDate}
                onChange={(event) => setNewBabyBirthDate(event.target.value)}
              />
              {contextError && <div className="error-text">{contextError}</div>}
              <button className="primary-btn" onClick={() => void createBaby()} disabled={!newBabyName.trim()}>
                Lisää lapsi
              </button>
            </>
          ) : (
            <p>Pyydä perheen Owneria lisäämään lapsen tiedot.</p>
          )}
          <button className="text-btn" onClick={() => void logout()}>Kirjaudu ulos</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <div className="topbar-title">iMiisa</div>
          <div className="topbar-subtitle">
            {families.find((family) => family.id === currentFamilyId)?.name ?? "Päiväkirja"}
            {currentBaby ? ` · ${currentBaby.name}` : ""}
          </div>
        </div>
        <div className="topbar-actions">
          {families.length > 1 && (
            <select
              className="topbar-select"
              aria-label="Valitse perhe"
              value={currentFamilyId}
              onChange={(event) => selectFamily(event.target.value)}
            >
              {families.map((family) => (
                <option key={family.id} value={family.id}>{family.name}</option>
              ))}
            </select>
          )}
          {babies.length > 1 && (
            <select
              className="topbar-select"
              aria-label="Valitse lapsi"
              value={selectedBabyId}
              onChange={(event) => selectBaby(event.target.value)}
            >
              {babies.map((baby) => (
                <option key={baby.id} value={baby.id}>{baby.name}</option>
              ))}
            </select>
          )}
          <span className={`role-badge role-${currentRole}`}>{currentRole}</span>
          <button
            className="profile-icon-btn"
            aria-label="Profiilivalikko"
            onClick={() => setProfileMenuOpen((prev) => !prev)}
          >
            👤
          </button>
          {profileMenuOpen && (
            <div className="profile-menu">
              {currentRole === "owner" && (
                <button
                  className="profile-menu-item"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setFamilyDialogOpen(true);
                    void loadFamilyMembers();
                  }}
                >
                  Hallitse perhettä
                </button>
              )}
              {appContext?.user.email && (
                <div className="profile-menu-email">{appContext.user.email}</div>
              )}
              <button
                className="profile-menu-item"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setNewFamilyDialogOpen(true);
                  setNewFamilyName("");
                  setContextError(null);
                }}
              >
                Luo uusi perhe
              </button>
              <button className="profile-menu-item" onClick={openNameDialog}>
                Vaihda nimi
              </button>
              <button className="profile-menu-item" onClick={() => void logout()}>
                Kirjaudu ulos
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="content">
        {canWrite && <section className="upload-card">
          <div className="upload-header">
            <h2>Lisää kuva</h2>
            <span>{photos.length} kuvaa yhteensä</span>
          </div>
          <div className="upload-row">
            <input
              className="date-input"
              type="date"
              aria-label="Kuvan päivämäärä"
              required
              value={uploadDate}
              onChange={(e) => setUploadDate(e.target.value)}
            />
            <button className="primary-btn upload-pick-btn" onClick={onPickFile}>
              <span className="upload-pick-btn-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                  <rect x="3.5" y="5" width="17" height="14" rx="3" />
                  <path d="M7.5 15.5l3.2-3.2a1.4 1.4 0 0 1 2 0l1.8 1.8" />
                  <path d="M13.5 14.5l1.7-1.7a1.4 1.4 0 0 1 2 0l2 2" />
                  <circle cx="9" cy="9.5" r="1.1" />
                </svg>
              </span>
              <span>Valitse kuva</span>
            </button>
          </div>
          <button
            className="journal-start-btn"
            onClick={() => {
              const photo = photos.find((candidate) => candidate.photo_date === uploadDate);
              openJournal(uploadDate, photo?.id ?? null);
            }}
          >
            <span aria-hidden="true">✦</span>
            Kerro päivän tapahtumat
          </button>
          <input ref={fileInputRef} className="hidden-input" type="file" accept="image/*" onChange={onFileSelected} />
          {photoMessage && <div className="success-text">{photoMessage}</div>}
          {photoError && <div className="error-text">{photoError}</div>}
        </section>}

        <nav className="tabs" aria-label="Päänavigaatio">
          <button className={`tab-btn ${activeTab === "photos" ? "active" : ""}`} onClick={() => changeTab("photos")}>
            <span className="tab-btn-content">
              <span className="tab-icon tab-icon-photo" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                  <rect x="3.5" y="5" width="17" height="14" rx="3" />
                  <path d="M7.5 15.5l3.2-3.2a1.4 1.4 0 0 1 2 0l1.8 1.8" />
                  <path d="M13.5 14.5l1.7-1.7a1.4 1.4 0 0 1 2 0l2 2" />
                  <circle cx="9" cy="9.5" r="1.1" />
                </svg>
              </span>
              <span className="tab-label">Kuvat</span>
            </span>
          </button>
          <button className={`tab-btn ${activeTab === "favorites" ? "active" : ""}`} onClick={() => changeTab("favorites")}>
            <span className="tab-btn-content">
              <span className="tab-icon" aria-hidden="true">
                ♡
              </span>
              <span className="tab-label">Suosikit</span>
            </span>
          </button>
          <button className={`tab-btn ${activeTab === "memories" ? "active" : ""}`} onClick={() => changeTab("memories")}>
            <span className="tab-btn-content">
              <span className="tab-icon tab-icon-memory" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                  <rect x="3.5" y="5" width="17" height="14" rx="3" />
                  <path d="M8 8.5h3.5M8 12h8M8 15.5h6" />
                </svg>
              </span>
              <span className="tab-label">Muistot</span>
            </span>
          </button>
        </nav>

        {renderGallery()}
      </main>

      {newFamilyDialogOpen && (
        <div className="dialog-overlay" role="dialog" aria-modal="true" aria-labelledby="new-family-title">
          <div className="name-dialog">
            <div className="name-dialog-title" id="new-family-title">Luo uusi perhe</div>
            <label className="field-label">Perheen nimi</label>
            <input
              className="input"
              value={newFamilyName}
              onChange={(event) => setNewFamilyName(event.target.value)}
              autoFocus
            />
            {contextError && <div className="error-text">{contextError}</div>}
            <div className="name-dialog-actions">
              <button className="chip-btn" onClick={() => setNewFamilyDialogOpen(false)}>
                Peruuta
              </button>
              <button
                className="primary-btn"
                onClick={() => void createFamily()}
                disabled={!newFamilyName.trim()}
              >
                Luo perhe
              </button>
            </div>
          </div>
        </div>
      )}

      {familyDialogOpen && currentRole === "owner" && (
        <div
          className="dialog-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="family-management-title"
        >
          <div className="name-dialog family-dialog">
            <div className="family-dialog-hero">
              <div>
                <span className="family-eyebrow">Perheen hallinta</span>
                <h2 id="family-management-title">
                  {families.find((family) => family.id === currentFamilyId)?.name}
                </h2>
                <p>Kutsu läheiset mukaan, ja pidä jokaisen oikeudet selkeinä.</p>
              </div>
              <button
                className="viewer-close inline-close"
                aria-label="Sulje perheen hallinta"
                onClick={() => setFamilyDialogOpen(false)}
              >
                ✕
              </button>
            </div>

            <section className="family-admin-section family-children-card">
              <div className="family-section-heading">
                <div>
                  <h3>Lapset</h3>
                  <p>Perheen kuvakokoelmat</p>
                </div>
                <span className="family-count">{babies.length}</span>
              </div>
              <div className="family-baby-list">
                {babies.map((baby) => (
                  <span className="family-child-chip" key={baby.id}>
                    <span aria-hidden="true">👶</span>
                    {baby.name}
                  </span>
                ))}
              </div>
              <details className="family-add-child">
                <summary>Lisää lapsi</summary>
                <div className="family-invite-row">
                  <input
                    className="input"
                    aria-label="Lapsen nimi"
                    placeholder="Lapsen nimi"
                    value={newBabyName}
                    onChange={(event) => setNewBabyName(event.target.value)}
                  />
                  <input
                    className="input"
                    aria-label="Lapsen syntymäpäivä"
                    type="date"
                    value={newBabyBirthDate}
                    onChange={(event) => setNewBabyBirthDate(event.target.value)}
                  />
                  <button
                    className="primary-btn"
                    onClick={() => void createBaby()}
                    disabled={!newBabyName.trim()}
                  >
                    Lisää
                  </button>
                </div>
              </details>
            </section>

            <section className="family-admin-section">
              <div className="family-section-heading">
                <div>
                  <h3>Perheen jäsenet</h3>
                  <p>{familyMembers.filter((member) => member.status === "active").length} aktiivista jäsentä</p>
                </div>
                <span className="family-count">{familyMembers.length}</span>
              </div>
              {familyMembersLoading ? (
                <div className="family-loading-card">Ladataan jäseniä…</div>
              ) : (
                <div className="family-member-card-grid">
                  {familyMembers.map((member) => (
                    <article className="family-member-card" key={member.id}>
                      <div className="family-member-card-top">
                        <span className={`member-avatar role-${member.role}`} aria-hidden="true">
                          {(member.invited_name || member.invited_email).charAt(0).toUpperCase()}
                        </span>
                        <div className="family-member-identity">
                          <strong>{member.invited_name || member.invited_email}</strong>
                          <div className="family-member-email">{member.invited_email}</div>
                        </div>
                        {member.status === "pending" && (
                          <span className="member-status-pill pending">Odottaa</span>
                        )}
                      </div>
                      <div className={`family-role-summary role-${member.role}`}>
                        <span className={`role-badge role-${member.role}`}>
                          {member.role === "owner" ? "Owner" : member.role === "parent" ? "Parent" : "Viewer"}
                        </span>
                        <span>
                          {member.role === "owner"
                            ? "Hallitsee perhettä ja sisältöä"
                            : member.role === "parent"
                              ? "Lisää ja muokkaa perheen sisältöä"
                              : "Katsoo, kommentoi ja reagoi"}
                        </span>
                      </div>
                      <div className="family-member-card-actions">
                        <label>
                          <span>Rooli</span>
                          <select
                            className="input"
                            aria-label={`Rooli käyttäjälle ${member.invited_name || member.invited_email}`}
                            value={member.role}
                            onChange={(event) =>
                              void updateFamilyMember(member.id, event.target.value as FamilyRole)
                            }
                          >
                            <option value="owner">Owner</option>
                            <option value="parent">Parent</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        </label>
                        <button
                          className="text-btn danger"
                          onClick={() => void removeFamilyMember(member.id)}
                        >
                          Poista
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="family-invite-card">
              <div className="family-section-heading">
                <div>
                  <span className="family-eyebrow">Kutsu mukaan</span>
                  <h3>Uusi perheen jäsen</h3>
                  <p>Valitse oikea rooli. Viewer voi osallistua keskusteluun mutta ei hallita sisältöä.</p>
                </div>
                <span className="family-invite-icon" aria-hidden="true">＋</span>
              </div>
              <div className="family-invite-grid">
                <label>
                  <span>Nimi</span>
                  <input
                    className="input"
                    placeholder="Esim. Mummi"
                    value={inviteName}
                    onChange={(event) => setInviteName(event.target.value)}
                  />
                </label>
                <label>
                  <span>Sähköposti</span>
                  <input
                    className="input"
                    type="email"
                    placeholder="sahkoposti@esimerkki.fi"
                    value={inviteEmail}
                    onChange={(event) => setInviteEmail(event.target.value)}
                  />
                </label>
                <label>
                  <span>Rooli</span>
                  <select
                    className="input"
                    aria-label="Kutsuttavan rooli"
                    value={inviteRole}
                    onChange={(event) => setInviteRole(event.target.value as FamilyRole)}
                  >
                    <option value="viewer">Viewer</option>
                    <option value="parent">Parent</option>
                    <option value="owner">Owner</option>
                  </select>
                </label>
                <button
                  className="primary-btn"
                  onClick={() => void inviteFamilyMember()}
                  disabled={!inviteName.trim() || !inviteEmail.trim()}
                >
                  Lähetä kutsu
                </button>
              </div>
            </section>
            {familyMemberError && <div className="error-text">{familyMemberError}</div>}
          </div>
        </div>
      )}

      {memoryPhotoPickerLabel && (
        <div
          className="dialog-overlay memory-photo-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="memory-photo-picker-title"
          onKeyDown={(e) => {
            if (e.key === "Escape" && !memorySaving) setMemoryPhotoPickerLabel(null);
          }}
        >
          <div className="memory-photo-dialog">
            <div className="memory-photo-dialog-header">
              <div>
                <h2 id="memory-photo-picker-title">Liitä kuva muistiin</h2>
                <p>{memoryPhotoPickerLabel}</p>
              </div>
              <button
                className="ghost-btn memory-photo-cancel"
                disabled={memorySaving}
                onClick={() => setMemoryPhotoPickerLabel(null)}
              >
                Peruuta
              </button>
            </div>
            <div className="memory-photo-help">Valitse kuva, jonka haluat yhdistää tähän muistiin.</div>
            {photoError && <div className="error-text">{photoError}</div>}
            {photos.length === 0 ? (
              <div className="empty-state">
                <div className="empty-title">Ei lisättäviä kuvia</div>
                <div className="empty-text">Lisää ensin kuva kuvagalleriaan.</div>
              </div>
            ) : (
              <div className="photo-grid memory-photo-grid">
                {[...photos]
                  .sort((a, b) => b.photo_date.localeCompare(a.photo_date))
                  .map((photo) => {
                    const linkedToMemory = photo.memory_caption === memoryPhotoPickerLabel;
                    const linkedPhotos = photos
                      .filter((candidate) => candidate.memory_caption === memoryPhotoPickerLabel)
                      .sort((a, b) => b.photo_date.localeCompare(a.photo_date));
                    return (
                      <button
                        key={photo.id}
                        className={`photo-card ${linkedToMemory ? "selected" : ""}`}
                        disabled={memorySaving}
                        onClick={async () => {
                          if (linkedToMemory) {
                            const index = linkedPhotos.findIndex((candidate) => candidate.id === photo.id);
                            setMemoryPhotoPickerLabel(null);
                            openViewer(linkedPhotos, index);
                            return;
                          }
                          const saved = await selectMemory(photo, memoryPhotoPickerLabel);
                          if (saved) {
                            setPhotoMessage(`Kuva lisättiin muistiin "${memoryPhotoPickerLabel}".`);
                            setMemoryPhotoPickerLabel(null);
                          }
                        }}
                        aria-label={
                          linkedToMemory
                            ? `Avaa ${formatPhotoDate(photo.photo_date)}, liitetty tähän muistiin`
                            : `Liitä ${formatPhotoDate(photo.photo_date)} muistiin ${memoryPhotoPickerLabel}`
                        }
                      >
                        {photo.photo_thumb_url ? (
                          <img src={photo.photo_thumb_url} alt={formatPhotoDate(photo.photo_date)} loading="lazy" decoding="async" />
                        ) : (
                          <div className="photo-placeholder">Ladataan…</div>
                        )}
                        <div className="photo-meta">
                          <span>{formatPhotoDate(photo.photo_date)}</span>
                          {(photo.memory_caption ?? "").trim() && <span className="photo-memory-label">{photo.memory_caption}</span>}
                        </div>
                        {linkedToMemory && <div className="memory-photo-selected">Liitetty</div>}
                      </button>
                    );
                  })}
              </div>
            )}
          </div>
        </div>
      )}

      {journalOpen && (
        <div className="dialog-overlay journal-overlay" role="dialog" aria-modal="true" aria-labelledby="journal-title">
          <div className="journal-dialog">
            <div className="journal-dialog-header">
              <div>
                <div className="journal-eyebrow">{formatPhotoDate(journalDate)}</div>
                <h2 id="journal-title">Kerro päivän tapahtumat</h2>
              </div>
              <button
                className="ghost-btn journal-close"
                aria-label="Sulje päivämerkintä"
                disabled={["recording", "transcribing", "processing", "saving"].includes(journalPhase)}
                onClick={closeJournal}
              >
                ✕
              </button>
            </div>

            {canWrite && journalPhase === "ready" && (
              <div className="journal-recording">
                <div className="journal-state">Valmis saneluun</div>
                <button
                  className="microphone-btn"
                  onClick={() => void startRecording()}
                  aria-label="Aloita sanelu"
                >
                  <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
                    <rect x="9" y="3.5" width="6" height="11" rx="3" />
                    <path d="M6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3.5M9 20.5h6" />
                  </svg>
                </button>
                <p>Paina mikrofonia ja kerro päivän tapahtumista luonnollisesti.</p>
                {pendingAudioRef.current && (
                  <button
                    className="primary-btn"
                    onClick={() => pendingAudioRef.current && void transcribePendingAudio(pendingAudioRef.current)}
                  >
                    Yritä puheentunnistusta uudelleen
                  </button>
                )}
                <div className="journal-divider">tai</div>
                <textarea
                  className="journal-textarea"
                  value={journalOriginal}
                  onChange={(event) => setJournalOriginal(event.target.value)}
                  placeholder="Kirjoita päivältä mieleen jääneet asiat…"
                  rows={5}
                />
                <button
                  className="primary-btn"
                  disabled={!journalOriginal.trim()}
                  onClick={() => void summarizeJournalText()}
                >
                  Muodosta päivämerkintä
                </button>
              </div>
            )}

            {journalPhase === "recording" && (
              <div className="journal-recording">
                <div className="journal-state recording">Tallentaa sanelua…</div>
                <button
                  className="microphone-btn recording"
                  onClick={stopRecording}
                  aria-label="Lopeta sanelu"
                >
                  <span className="stop-square" aria-hidden="true" />
                </button>
                <p>Paina pysäyttääksesi. Ääntä ei tallenneta pysyvästi.</p>
              </div>
            )}

            {(journalPhase === "transcribing" || journalPhase === "processing") && (
              <div className="journal-processing">
                <div className="journal-spinner" aria-hidden="true" />
                <div className="journal-state">
                  {journalPhase === "transcribing" ? "Muunnetaan puhe tekstiksi…" : "Käsittelee päivämerkintää…"}
                </div>
                <p>Alkuperäinen teksti säilyy, jos käsittely keskeytyy.</p>
              </div>
            )}

            {canWrite && (journalPhase === "review" || journalPhase === "saving") && (
              <div className="journal-review">
                <div className="journal-state">Tarkista päivämerkintä</div>
                <label className="journal-field">
                  <span>Alkuperäinen sanelu</span>
                  <textarea
                    className="journal-textarea transcript"
                    value={journalOriginal}
                    onChange={(event) => {
                      setJournalOriginal(event.target.value);
                      setJournalReplaceConfirm(false);
                    }}
                    rows={5}
                    disabled={journalPhase === "saving"}
                  />
                </label>
                <button
                  className="ghost-btn"
                  disabled={journalPhase === "saving" || !journalOriginal.trim()}
                  onClick={() => void summarizeJournalText()}
                >
                  Muodosta teksti uudelleen
                </button>
                <label className="journal-field">
                  <span>Päivämerkintä</span>
                  <textarea
                    className="journal-textarea entry"
                    value={journalText}
                    onChange={(event) => {
                      setJournalText(event.target.value);
                      setJournalReplaceConfirm(false);
                    }}
                    rows={5}
                    disabled={journalPhase === "saving"}
                  />
                </label>
                {journalReplaceConfirm && (
                  <div className="confirm-box">
                    <span>Korvataanko tämän päivän aiempi päivämerkintä?</span>
                    <div className="confirm-actions">
                      <button className="primary-btn" disabled={journalPhase === "saving"} onClick={() => void saveJournalEntry()}>
                        Korvaa merkintä
                      </button>
                      <button className="chip-btn" onClick={() => setJournalReplaceConfirm(false)}>
                        Peruuta
                      </button>
                    </div>
                  </div>
                )}
                <div className="journal-actions">
                  {dayEntries.some((entry) => entry.entry_date === journalDate) && (
                    <button className="text-btn danger" disabled={journalPhase === "saving"} onClick={() => void deleteJournalEntry()}>
                      {journalDeleteConfirm ? "Vahvista poisto" : "Poista merkintä"}
                    </button>
                  )}
                  <button
                    className="primary-btn"
                    disabled={journalPhase === "saving" || !journalOriginal.trim() || !journalText.trim()}
                    onClick={() => void saveJournalEntry()}
                  >
                    {journalPhase === "saving" ? "Tallentaa…" : "Tallenna"}
                  </button>
                </div>
              </div>
            )}

            {journalPhase === "saved" && (
              <div className="journal-saved">
                <div className="journal-saved-icon" aria-hidden="true">✓</div>
                <div className="journal-state">Tallennettu</div>
                <p>{journalText}</p>
                <button className="primary-btn" onClick={closeJournal}>Valmis</button>
              </div>
            )}

            {!canWrite && journalText && (
              <div className="journal-read-only">
                <div className="journal-state">Päivän tapahtumat</div>
                <p>{journalText}</p>
                {journalOriginal && (
                  <details>
                    <summary>Alkuperäinen sanelu</summary>
                    <p>{journalOriginal}</p>
                  </details>
                )}
              </div>
            )}

            {journalError && <div className="error-text journal-error" role="alert">{journalError}</div>}
          </div>
        </div>
      )}

      {viewerOpen && currentPhoto && (
        <div className="viewer-overlay">
          <div className="viewer-panel">
            <div className="viewer-image-wrap">
              {currentPhoto.photo_full_url || currentPhoto.photo_thumb_url ? (
                <img
                  src={currentPhoto.photo_full_url ?? currentPhoto.photo_thumb_url}
                  alt={formatPhotoDate(currentPhoto.photo_date)}
                  className="viewer-image"
                />
              ) : (
                <div className="viewer-image placeholder">Ladataan…</div>
              )}
              <div className="viewer-topbar">
                <div className="viewer-date">{formatPhotoDate(currentPhoto.photo_date)}</div>
              </div>
              <button className="viewer-close" aria-label="Sulje kuva" onClick={() => setViewerOpen(false)}>
                ✕
              </button>
            </div>

            <div className="viewer-body">
              {canWrite ? (
                <div className="viewer-actions">
                  <button className={`favorite-icon-btn ${currentPhoto.is_favorite ? "active" : ""}`} onClick={() => void toggleFavorite(currentPhoto)}>
                    {currentPhoto.is_favorite ? "❤️" : "♡"}
                  </button>
                  <button className="chip-btn" onClick={() => setMemoryPickerOpen((prev) => !prev)}>
                    {memoryPickerOpen ? "Sulje muistovalikko" : "📝 Muisto"}
                  </button>
                  <button
                    className="chip-btn"
                    onClick={() => openJournal(currentPhoto.photo_date, currentPhoto.id)}
                  >
                    ✦ Kerro päivän tapahtumat
                  </button>
                  <button className="chip-btn danger" onClick={() => setDeleteConfirmOpen(true)}>
                    Poista kuva
                  </button>
                </div>
              ) : (
                <div className="read-only-notice">Sinulla on tämän perheen tiedoille katseluoikeus.</div>
              )}

              {deleteConfirmOpen && (
                <div className="confirm-box">
                  <span>Poistetaanko kuva?</span>
                  <div className="confirm-actions">
                    <button className="chip-btn danger" onClick={() => void deletePhoto(currentPhoto)}>
                      Poista
                    </button>
                    <button className="chip-btn" onClick={() => setDeleteConfirmOpen(false)}>
                      Peruuta
                    </button>
                  </div>
                </div>
              )}

              {memoryPickerOpen && (
                <div className="memory-picker-panel">
                  {(currentPhoto.memory_caption ?? "").trim() && (
                    <div className="memory-active-line">
                      Muisto: <strong>{currentPhoto.memory_caption}</strong>
                    </div>
                  )}
                  {!memoryTagSet.has((currentPhoto.memory_caption ?? "").trim()) && (currentPhoto.memory_caption ?? "").trim() && (
                    <div className="memory-legacy-note">Aiempi muisto: {currentPhoto.memory_caption}</div>
                  )}
                  <div className="memory-picker">
                    <button className="memory-option clear" disabled={memorySaving} onClick={() => void selectMemory(currentPhoto, null)}>
                      Poista muistovalinta
                    </button>
                    {memoryTagOptions.map((memoryLabel) => (
                      <button
                        key={memoryLabel}
                        className={`memory-option ${currentPhoto.memory_caption === memoryLabel ? "selected" : ""}`}
                        disabled={memorySaving}
                        onClick={() => void selectMemory(currentPhoto, memoryLabel)}
                      >
                        {memoryLabel}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="viewer-reactions">
                {REACTION_EMOJIS.map((emoji) => {
                  const emojiReactions = reactions.filter((reaction) => reaction.emoji === emoji);
                  if (emojiReactions.length === 0) return null;
                  const reacted = emojiReactions.some(
                    (reaction) => reaction.created_by === appContext?.user.id,
                  );
                  return (
                    <button
                      key={emoji}
                      className={`reaction-pill ${reacted ? "active" : ""}`}
                      aria-label={`Näytä reaktion ${emoji} jättäneet henkilöt`}
                      aria-expanded={reactionDetailsEmoji === emoji}
                      onClick={() => {
                        setReactionPickerOpen(false);
                        setReactionDetailsEmoji((current) => current === emoji ? null : emoji);
                      }}
                    >
                      <span className="reaction-emoji">{emoji}</span>
                      <span className="reaction-count">{emojiReactions.length}</span>
                    </button>
                  );
                })}
                <button
                  className="reaction-picker-btn"
                  aria-label="Avaa emoji-valitsin"
                  aria-expanded={reactionPickerOpen}
                  onClick={() => setReactionPickerOpen((open) => !open)}
                >
                  <span aria-hidden="true">☺</span>
                  <span>Reagoi</span>
                </button>
              </div>
              {reactionPickerOpen && (
                <div className="reaction-picker" aria-label="Valitse emoji-reaktio">
                  {REACTION_EMOJIS.map((emoji) => {
                    const reacted = reactions.some(
                      (reaction) =>
                        reaction.emoji === emoji &&
                        reaction.created_by === appContext?.user.id,
                    );
                    return (
                      <button
                        key={emoji}
                        className={reacted ? "active" : ""}
                        aria-label={`${reacted ? "Poista" : "Lisää"} reaktio ${emoji}`}
                        aria-pressed={reacted}
                        onClick={() => {
                          void toggleReaction(currentPhoto.id, emoji);
                          setReactionPickerOpen(false);
                        }}
                      >
                        {emoji}
                      </button>
                    );
                  })}
                </div>
              )}
              {reactionError && <div className="error-text">{reactionError}</div>}

              {reactionDetailsEmoji && (
                <section className="reaction-details" aria-label="Reaktioiden jättäjät">
                  <div className="reaction-details-header">
                    <strong>{reactionDetailsEmoji} Reagoineet</strong>
                    <button
                      className="text-btn"
                      onClick={() => setReactionDetailsEmoji(null)}
                      aria-label="Sulje reagoineiden lista"
                    >
                      Sulje
                    </button>
                  </div>
                  <div className="reaction-people">
                    {reactions
                      .filter((reaction) => reaction.emoji === reactionDetailsEmoji)
                      .map((reaction) => (
                        <div className="reaction-person" key={reaction.id}>
                          <span className="member-avatar" aria-hidden="true">
                            {reaction.created_by ? reaction.reactor_name.charAt(0).toUpperCase() : "?"}
                          </span>
                          <span>
                            {reaction.reactor_name}
                            {!reaction.created_by && (
                              <small className="reaction-person-note">Aiempi reaktio, jättäjä ei ole tiedossa</small>
                            )}
                          </span>
                          <span aria-hidden="true">{reaction.emoji}</span>
                        </div>
                      ))}
                  </div>
                </section>
              )}

              {(() => {
                const entry = dayEntries.find((item) => item.entry_date === currentPhoto.photo_date);
                if (!entry) return null;
                return (
                  <section className="journal-preview">
                    <div className="journal-preview-heading">Päivän tapahtumat</div>
                    <p>{entry.entry_text}</p>
                    {canWrite && (
                      <button className="text-btn" onClick={() => openJournal(entry.entry_date, currentPhoto.id)}>
                        Muokkaa
                      </button>
                    )}
                  </section>
                );
              })()}

              <div className="comments-section">
                <div className="comments-heading">Kommentit</div>
                {commentsLoading ? (
                  <div className="empty-text">Ladataan kommentteja…</div>
                ) : comments.length === 0 ? (
                  <div className="empty-text">Ei kommentteja vielä</div>
                ) : (
                  <div className="comment-list">
                    {comments.map((comment) => (
                      <div key={comment.id} className="comment-item">
                        {editingCommentId === comment.id ? (
                          <div className="comment-edit">
                            <input
                              className="input"
                              value={editingBody}
                              onChange={(e) => setEditingBody(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void updateComment(comment.id, currentPhoto.id, editingBody);
                                if (e.key === "Escape") {
                                  setEditingCommentId(null);
                                  setEditingBody("");
                                }
                              }}
                              autoFocus
                            />
                            <div className="comment-actions">
                              <button
                                className="chip-btn"
                                disabled={!editingBody.trim()}
                                onClick={() => void updateComment(comment.id, currentPhoto.id, editingBody)}
                              >
                                Tallenna
                              </button>
                              <button
                                className="chip-btn"
                                onClick={() => {
                                  setEditingCommentId(null);
                                  setEditingBody("");
                                }}
                              >
                                Peruuta
                              </button>
                            </div>
                          </div>
                        ) : deleteCommentId === comment.id ? (
                          <div className="comment-edit">
                            <div className="empty-text">Poistetaanko kommentti?</div>
                            <div className="comment-actions">
                              <button className="chip-btn danger" onClick={() => void deleteComment(comment.id, currentPhoto.id)}>
                                Poista
                              </button>
                              <button className="chip-btn" onClick={() => setDeleteCommentId(null)}>
                                Peruuta
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="comment-author">{comment.author_name?.trim() ? comment.author_name : "Tuntematon"}</div>
                            <div className="comment-body">{comment.body}</div>
                            <div className="comment-footer">
                              <span>{formatCommentTime(comment.created_at)}</span>
                              {comment.created_by === appContext?.user.id && (
                                <div className="comment-actions-inline">
                                  <button
                                    className="text-btn"
                                    onClick={() => {
                                      setEditingCommentId(comment.id);
                                      setEditingBody(comment.body);
                                      setDeleteCommentId(null);
                                    }}
                                  >
                                    Muokkaa
                                  </button>
                                  <button
                                    className="text-btn danger"
                                    onClick={() => {
                                      setDeleteCommentId(comment.id);
                                      setEditingCommentId(null);
                                    }}
                                  >
                                    Poista
                                  </button>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {commentAuthorName ? (
                <div className="comment-input-row">
                  <input
                    className="input"
                    value={commentInput}
                    onChange={(e) => setCommentInput(e.target.value)}
                    placeholder="Kirjoita kommentti…"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void submitComment(currentPhoto.id);
                    }}
                  />
                  <button className="primary-btn" disabled={!commentInput.trim()} onClick={() => void submitComment(currentPhoto.id)}>
                    Lähetä
                  </button>
                </div>
              ) : (
                <div className="author-card">
                  <div className="field-label">Millä nimellä haluat näkyä kommenteissa?</div>
                  <div className="comment-input-row">
                    <input
                      className="input"
                      value={commentAuthorInput}
                      onChange={(e) => setCommentAuthorInput(e.target.value)}
                      placeholder="Kirjoita nimesi…"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") submitCommentAuthorName();
                      }}
                    />
                    <button className="primary-btn" disabled={!commentAuthorInput.trim()} onClick={submitCommentAuthorName}>
                      Tallenna
                    </button>
                  </div>
                  {commentAuthorError && <div className="error-text">{commentAuthorError}</div>}
                </div>
              )}

              {commentError && <div className="error-text">{commentError}</div>}
            </div>
          </div>
        </div>
      )}

      {nameDialogOpen && (
        <div className="dialog-overlay">
          <div className="name-dialog">
            <div className="name-dialog-title">Vaihda kommenttinimi</div>
            <div className="name-dialog-current">
              Nykyinen nimi: <strong>{commentAuthorName?.trim() ? commentAuthorName : "Ei asetettu"}</strong>
            </div>
            <input
              className="input"
              value={profileNameInput}
              onChange={(e) => {
                setProfileNameInput(e.target.value);
                setProfileNameError(null);
              }}
              placeholder="Uusi kommenttinimi"
              onKeyDown={(e) => {
                if (e.key === "Enter") saveCommentAuthorName();
                if (e.key === "Escape") setNameDialogOpen(false);
              }}
              autoFocus
            />
            {profileNameError && <div className="error-text">{profileNameError}</div>}
            <div className="name-dialog-actions">
              <button className="chip-btn" onClick={() => setNameDialogOpen(false)}>
                Peruuta
              </button>
              <button className="primary-btn" onClick={saveCommentAuthorName}>
                Tallenna
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
