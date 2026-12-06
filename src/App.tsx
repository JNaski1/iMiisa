import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./lib/supabase";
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
};

type PhotoReaction = {
  id: string;
  photo_id: string;
  emoji: string;
};

type SupabaseErrorShape = {
  code?: string | null;
  message: string;
  details?: string | null;
  hint?: string | null;
};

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
const SIGNED_URL_TTL_SECONDS = 12 * 60 * 60;
const SIGNED_URL_REFRESH_GUARD_MS = 10 * 60 * 1000;
const GALLERY_THUMBNAIL_WIDTH = 560;
const THUMBNAIL_CACHE_VERSION = "thumb-v3";
type SignedUrlVariant = "thumb" | "full";

function getSignedUrlCacheKey(path: string, variant: SignedUrlVariant) {
  if (variant === "thumb") return `${THUMBNAIL_CACHE_VERSION}:${path}`;
  return `${variant}:${path}`;
}

function readCachedSignedUrl(
  cache: Map<string, { url: string; expiry: number }>,
  path: string,
  variant: SignedUrlVariant
) {
  const cached = cache.get(getSignedUrlCacheKey(path, variant));
  if (!cached) return null;
  if (cached.expiry < Date.now() + SIGNED_URL_REFRESH_GUARD_MS) return null;
  return cached.url;
}

async function getSignedUrlForPath(
  cache: Map<string, { url: string; expiry: number }>,
  path: string,
  variant: SignedUrlVariant
) {
  const nowMs = Date.now();
  const key = getSignedUrlCacheKey(path, variant);
  const cached = cache.get(key);
  if (cached && cached.expiry > nowMs + SIGNED_URL_REFRESH_GUARD_MS) return cached.url;

  try {
    const options =
      variant === "thumb"
        ? {
            transform: {
              width: GALLERY_THUMBNAIL_WIDTH,
              resize: "contain" as const,
              quality: 72,
            },
          }
        : undefined;
    const { data } = await supabase.storage
      .from("daily-photos")
      .createSignedUrl(path, SIGNED_URL_TTL_SECONDS, options);
    const signed = data?.signedUrl ?? null;
    if (signed) {
      cache.set(key, { url: signed, expiry: nowMs + SIGNED_URL_TTL_SECONDS * 1000 });
    }
    return signed;
  } catch (error) {
    console.error("signed url error", error);
    return cached?.url ?? null;
  }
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
  const AUTH_KEY = "imiisa_authenticated";
  const BABY_KEY = "imiisa_current_baby";
  const BABY_ID_KEY = "imiisa_current_baby_id";
  const COMMENT_AUTHOR_NAME_KEY = "imiisa_comment_author_name";

  const readAuth = () => {
    try {
      return sessionStorage.getItem(AUTH_KEY) === "true";
    } catch {
      return false;
    }
  };

  const writeAuth = (v: boolean) => {
    try {
      if (v) sessionStorage.setItem(AUTH_KEY, "true");
      else sessionStorage.removeItem(AUTH_KEY);
    } catch {
      // ignore
    }
  };

  const readCurrentBaby = (): Baby | null => {
    try {
      const raw = sessionStorage.getItem(BABY_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Baby;
      if (!parsed?.id) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const readCurrentBabyId = (): string | null => {
    try {
      return sessionStorage.getItem(BABY_ID_KEY);
    } catch {
      return null;
    }
  };

  const writeCurrentBaby = (baby: Baby | null) => {
    try {
      if (baby) {
        sessionStorage.setItem(BABY_KEY, JSON.stringify(baby));
        sessionStorage.setItem(BABY_ID_KEY, baby.id);
      } else {
        sessionStorage.removeItem(BABY_KEY);
        sessionStorage.removeItem(BABY_ID_KEY);
      }
    } catch {
      // ignore
    }
  };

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

  const initialBaby = readCurrentBaby();
  const initialBabyId = readCurrentBabyId() ?? initialBaby?.id ?? null;
  const initialCommentAuthorName = readCommentAuthorName();

  const [authenticated, setAuthenticated] = useState<boolean>(() => readAuth() && !!initialBabyId);
  const [currentBaby, setCurrentBaby] = useState<Baby | null>(() => initialBaby);
  const [currentBabyId, setCurrentBabyId] = useState<string | null>(() => initialBabyId);
  const [babies, setBabies] = useState<Baby[]>([]);
  const [selectedBabyId, setSelectedBabyId] = useState<string>(() => initialBabyId ?? "");
  const [babiesLoading, setBabiesLoading] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<MainTab>("photos");
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [photosLoading, setPhotosLoading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoMessage, setPhotoMessage] = useState<string | null>(null);

  const [uploadDate, setUploadDate] = useState<string>(() => getDateKey(new Date()));
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const signedUrlCache = useRef<Map<string, { url: string; expiry: number }>>(new Map());
  const photosLoadToken = useRef(0);

  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerList, setViewerList] = useState<PhotoRecord[]>([]);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const currentPhoto = viewerList[viewerIndex] ?? null;

  const [reactions, setReactions] = useState<PhotoReaction[]>([]);
  const [allReactions, setAllReactions] = useState<Record<string, PhotoReaction[]>>({});
  const [allCommentCounts, setAllCommentCounts] = useState<Record<string, number>>({});
  const [reactionError, setReactionError] = useState<string | null>(null);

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

  useEffect(() => {
    if (authenticated) return;
    (async () => {
      setBabiesLoading(true);
      const { data, error } = await supabase
        .from("babies")
        .select("id, name, birth_date")
        .order("created_at", { ascending: true });

      if (error) {
        console.error("Virhe ladattaessa vauvalistaa:", error);
        setBabies([]);
        setBabiesLoading(false);
        return;
      }

      const rows = (data ?? []) as Baby[];
      setBabies(rows);
      setSelectedBabyId((prev) => (prev && rows.some((b) => b.id === prev) ? prev : rows[0]?.id ?? ""));
      setBabiesLoading(false);
    })();
  }, [authenticated]);

  function changeTab(tab: MainTab) {
    setActiveTab(tab);
    setProfileMenuOpen(false);
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    });
  }

  async function handleUnlock() {
    const babyId = selectedBabyId;
    const pin = pinInput.trim();

    if (!babyId) {
      setPinError("Valitse vauva");
      return;
    }
    if (!pin) {
      setPinError("Anna PIN");
      return;
    }

    const { data, error } = await supabase
      .from("babies")
      .select("id, name, birth_date, pin")
      .eq("id", babyId)
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error("Virhe kirjautumisessa:", error);
      setPinError("Kirjautuminen epäonnistui. Tarkista, että babies-taulu ja data on kunnossa.");
      return;
    }

    if (!data) {
      setPinError("Vauvaa ei löytynyt");
      return;
    }

    if ((data as { pin?: string | null }).pin !== pin) {
      setPinError("Väärä PIN");
      return;
    }

    const baby: Baby = { id: data.id, name: data.name, birth_date: data.birth_date };
    writeCurrentBaby(baby);
    writeAuth(true);
    setCurrentBaby(baby);
    setCurrentBabyId(baby.id);
    setAuthenticated(true);
    setPinInput("");
    setPinError(null);
  }

  function logout() {
    writeAuth(false);
    writeCurrentBaby(null);
    setAuthenticated(false);
    setCurrentBaby(null);
    setCurrentBabyId(null);
    setPinInput("");
    setPinError(null);
    setPhotos([]);
    setAllReactions({});
    setAllCommentCounts({});
    setViewerOpen(false);
  }

  function openNameDialog() {
    setProfileMenuOpen(false);
    setProfileNameInput(commentAuthorName ?? "");
    setProfileNameError(null);
    setNameDialogOpen(true);
  }

  function saveCommentAuthorName() {
    const nextName = profileNameInput.trim();
    if (!nextName) {
      setProfileNameError("Nimi ei voi olla tyhjä.");
      return;
    }
    writeCommentAuthorName(nextName);
    setCommentAuthorName(nextName);
    setCommentAuthorError(null);
    setProfileNameError(null);
    setNameDialogOpen(false);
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

  async function hydrateThumbnailUrls(loadToken: number, rows: PhotoRecord[]) {
    const pending = rows.filter((row) => !row.photo_thumb_url);
    const chunkSize = 10;

    for (let i = 0; i < pending.length; i += chunkSize) {
      if (photosLoadToken.current !== loadToken) return;
      const chunk = pending.slice(i, i + chunkSize);
      const signedChunk = await Promise.all(
        chunk.map(async (row) => ({
          id: row.id,
          url: await getSignedUrlForPath(signedUrlCache.current, row.photo_path, "thumb"),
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
    const fullUrl = await getSignedUrlForPath(signedUrlCache.current, photo.photo_path, "full");
    if (!fullUrl) return;
    mergePhotoUrls(photo.id, { full: fullUrl });
  }

  async function loadAllReactions(photoIds: string[]) {
    if (!currentBabyId || photoIds.length === 0) {
      setAllReactions({});
      return;
    }
    const { data, error } = await supabase
      .from("photo_reactions")
      .select("id, photo_id, emoji")
      .in("photo_id", photoIds)
      .eq("baby_id", currentBabyId);

    if (error) {
      console.error("loadAllReactions error:", error.message, error.code, error.details);
      return;
    }

    const map: Record<string, PhotoReaction[]> = {};
    photoIds.forEach((id) => {
      map[id] = [];
    });

    (data ?? []).forEach((r) => {
      if (!map[r.photo_id]) map[r.photo_id] = [];
      map[r.photo_id].push({ id: r.id, photo_id: r.photo_id, emoji: r.emoji });
    });

    setAllReactions(map);
  }

  async function loadAllCommentCounts(photoIds: string[]) {
    if (!currentBabyId || photoIds.length === 0) {
      setAllCommentCounts({});
      return;
    }

    const { data, error } = await supabase
      .from("photo_comments")
      .select("photo_id")
      .in("photo_id", photoIds)
      .eq("baby_id", currentBabyId);

    if (error) {
      console.error("loadAllCommentCounts error:", error.message, error.code, error.details);
      return;
    }

    const counts: Record<string, number> = {};
    photoIds.forEach((id) => {
      counts[id] = 0;
    });
    (data ?? []).forEach((row) => {
      counts[row.photo_id] = (counts[row.photo_id] ?? 0) + 1;
    });
    setAllCommentCounts(counts);
  }

  async function loadAllPhotos() {
    if (!currentBabyId) return;
    const loadToken = ++photosLoadToken.current;
    setPhotosLoading(true);
    setPhotoError(null);
    try {
      const { data, error } = await supabase
        .from("daily_photos")
        .select("*")
        .eq("baby_id", currentBabyId)
        .order("photo_date", { ascending: false });

      if (error) {
        console.error("loadAllPhotos error", error);
        setPhotos([]);
        setPhotoError("Kuvien lataus epäonnistui.");
        return;
      }

      const rows = (data ?? []) as Array<Record<string, unknown>>;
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
            url: await getSignedUrlForPath(signedUrlCache.current, row.photo_path, "thumb"),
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
    if (!authenticated || !currentBabyId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadAllPhotos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, currentBabyId]);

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
    if (!currentBabyId) return [];
    const { data, error } = await supabase
      .from("photo_reactions")
      .select("id, photo_id, emoji")
      .eq("photo_id", photoId)
      .eq("baby_id", currentBabyId);

    if (error) {
      console.error("loadReactions error:", error.message, error.code, error.details);
      return [];
    }

    const fresh = (data ?? []) as PhotoReaction[];
    setReactions(fresh);
    return fresh;
  }

  async function toggleReaction(photoId: string, emoji: string) {
    if (!currentBabyId) return;
    setReactionError(null);

    const { data: existing, error: findErr } = await supabase
      .from("photo_reactions")
      .select("id")
      .eq("photo_id", photoId)
      .eq("baby_id", currentBabyId)
      .eq("emoji", emoji)
      .maybeSingle();

    if (findErr) {
      console.error("toggleReaction find error:", findErr.message, findErr.code, findErr.details);
      setReactionError("Reaktiota ei voitu käsitellä.");
      return;
    }

    if (existing) {
      const { error: delErr } = await supabase.from("photo_reactions").delete().eq("id", existing.id);
      if (delErr) {
        console.error("toggleReaction delete error:", delErr.message, delErr.code, delErr.details);
        setReactionError("Reaktion poisto epäonnistui.");
        return;
      }
    } else {
      const { error: insErr } = await supabase
        .from("photo_reactions")
        .insert({ photo_id: photoId, baby_id: currentBabyId, emoji });
      if (insErr) {
        console.error("toggleReaction insert error:", insErr.message, insErr.code, insErr.details);
        setReactionError("Reaktion tallennus epäonnistui.");
        return;
      }
    }

    const fresh = await loadReactions(photoId);
    setAllReactions((prev) => ({ ...prev, [photoId]: fresh }));
  }

  async function loadComments(photoId: string) {
    if (!currentBabyId) return;
    setCommentsLoading(true);
    setCommentError(null);
    const { data, error } = await supabase
      .from("photo_comments")
      .select("id, photo_id, body, created_at, author_name")
      .eq("photo_id", photoId)
      .eq("baby_id", currentBabyId)
      .order("created_at", { ascending: true });
    if (error) {
      console.error("loadComments error:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      setCommentError("Kommentteja ei voitu ladata.");
      setComments([]);
      setCommentsLoading(false);
      return;
    }
    const loaded = (data ?? []) as PhotoComment[];
    setComments(loaded);
    setAllCommentCounts((prev) => ({ ...prev, [photoId]: loaded.length }));
    setCommentsLoading(false);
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
    if (!currentBabyId || !body) return;
    if (!commentAuthorName) {
      setCommentAuthorError("Anna nimi ennen kommentointia.");
      return;
    }
    setCommentError(null);
    setCommentAuthorError(null);

    const { error } = await supabase
      .from("photo_comments")
      .insert({ photo_id: photoId, baby_id: currentBabyId, body, author_name: commentAuthorName });

    if (error) {
      console.error("submitComment error:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      setCommentError(getCommentFailureMessage(error, "insert"));
      return;
    }

    setCommentInput("");
    await loadComments(photoId);
  }

  async function updateComment(commentId: string, photoId: string, newBody: string) {
    const body = newBody.trim();
    if (!currentBabyId || !body) return;
    setCommentError(null);

    const { error } = await supabase
      .from("photo_comments")
      .update({ body })
      .eq("id", commentId)
      .eq("baby_id", currentBabyId);

    if (error) {
      console.error("updateComment error:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      setCommentError(getCommentFailureMessage(error, "update"));
      return;
    }

    setEditingCommentId(null);
    setEditingBody("");
    await loadComments(photoId);
  }

  async function deleteComment(commentId: string, photoId: string) {
    if (!currentBabyId) return;
    setCommentError(null);

    const { error } = await supabase
      .from("photo_comments")
      .delete()
      .eq("id", commentId)
      .eq("baby_id", currentBabyId);

    if (error) {
      console.error("deleteComment error:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      setCommentError(getCommentFailureMessage(error, "delete"));
      return;
    }

    setDeleteCommentId(null);
    await loadComments(photoId);
  }

  async function uploadPhotoForDate(file: File, dateKey: string) {
    if (!currentBabyId) {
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
      const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")) : ".jpg";
      const path = `${currentBabyId}/${dateKey}${ext}`;

      const uploadResult = await supabase.storage.from("daily-photos").upload(path, file, { upsert: true });
      if (uploadResult.error) throw uploadResult.error;

      const nowIso = new Date().toISOString();
      const { data, error } = await supabase
        .from("daily_photos")
        .upsert(
          {
            baby_id: currentBabyId,
            photo_date: dateKey,
            photo_path: path,
            photo_url: path,
            created_at: nowIso,
          },
          { onConflict: "baby_id,photo_date" }
        )
        .select("*")
        .maybeSingle();

      if (error) throw error;

      const signedThumb = await getSignedUrlForPath(signedUrlCache.current, path, "thumb");
      const fresh: PhotoRecord = {
        id: data?.id ?? "",
        photo_date: dateKey,
        photo_path: path,
        photo_thumb_url: signedThumb ?? undefined,
        photo_full_url: undefined,
        is_favorite: Boolean(data?.is_favorite),
        memory_caption: typeof data?.memory_caption === "string" ? data.memory_caption : null,
      };

      setPhotos((prev) => {
        const withoutSameDate = prev.filter((p) => p.photo_date !== dateKey);
        return [fresh, ...withoutSameDate].sort((a, b) => b.photo_date.localeCompare(a.photo_date));
      });
      setPhotoMessage("Kuva tallennettu");
      await loadAllPhotos();
    } catch (error) {
      console.error("upload photo failed", error);
      setPhotoError("Kuvan tallennus epäonnistui. Yritä uudelleen.");
      setPhotoMessage(null);
    }
  }

  async function deletePhoto(photo: PhotoRecord) {
    if (!currentBabyId) return;
    setPhotoError(null);

    try {
      const { error: removeError } = await supabase.storage.from("daily-photos").remove([photo.photo_path]);
      if (removeError) throw removeError;

      const { error: dbError } = await supabase
        .from("daily_photos")
        .delete()
        .eq("id", photo.id)
        .eq("baby_id", currentBabyId);
      if (dbError) throw dbError;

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
      console.error("delete photo failed", error);
      setPhotoError("Kuvan poisto epäonnistui.");
    }
  }

  async function toggleFavorite(photo: PhotoRecord) {
    if (!currentBabyId) return;
    setPhotoError(null);
    const nextValue = !photo.is_favorite;
    const { error } = await supabase
      .from("daily_photos")
      .update({ is_favorite: nextValue })
      .eq("id", photo.id)
      .eq("baby_id", currentBabyId);

    if (error) {
      console.error("toggleFavorite error", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      setPhotoError(getPhotoFeatureFailureMessage(error, "favorite"));
      return;
    }

    setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, is_favorite: nextValue } : p)));
    setViewerList((prev) => prev.map((p) => (p.id === photo.id ? { ...p, is_favorite: nextValue } : p)));
  }

  async function selectMemory(photo: PhotoRecord, memoryLabel: string | null): Promise<boolean> {
    if (!currentBabyId) return false;
    setPhotoError(null);
    setMemorySaving(true);

    const { error } = await supabase
      .from("daily_photos")
      .update({ memory_caption: memoryLabel })
      .eq("id", photo.id)
      .eq("baby_id", currentBabyId);

    setMemorySaving(false);
    if (error) {
      console.error("saveMemory error", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      setPhotoError(getPhotoFeatureFailureMessage(error, "memory"));
      return false;
    }

    setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, memory_caption: memoryLabel } : p)));
    setViewerList((prev) => prev.map((p) => (p.id === photo.id ? { ...p, memory_caption: memoryLabel } : p)));
    setMemoryPickerOpen(false);
    return true;
  }

  function prepareViewerForPhoto(photo: PhotoRecord) {
    setDeleteConfirmOpen(false);
    setMemoryPickerOpen(false);
    setEditingCommentId(null);
    setDeleteCommentId(null);
    setCommentError(null);
    setReactionError(null);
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
    const groups: Array<{ key: string; label: string; photos: PhotoRecord[] }> = [];
    const map = new Map<string, PhotoRecord[]>();

    activePhotos.forEach((photo) => {
      const key = photo.photo_date.slice(0, 7);
      const arr = map.get(key) ?? [];
      arr.push(photo);
      map.set(key, arr);
    });

    Array.from(map.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .forEach(([key, group]) => {
        groups.push({
          key,
          label: formatMonthLabel(group[0].photo_date),
          photos: group.sort((a, b) => b.photo_date.localeCompare(a.photo_date)),
        });
      });

    return groups;
  }, [activePhotos]);

  function renderGallery() {
    if (photosLoading) return <div className="empty-state">Ladataan kuvia…</div>;
    if (activeTab === "memories") {
      const mappedCount = memoryEntries.filter((entry) => entry.photos.length > 0).length;
      const mappedPhotoCount = memoryEntries.reduce((total, entry) => total + entry.photos.length, 0);

      return (
        <div className="gallery-sections">
          <section className="month-section memories-intro">
            <header className="month-header memories-header">
              <h2>Miisan muistot</h2>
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
                      setPhotoError(null);
                      setMemoryPhotoPickerLabel(entry.label);
                    }}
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
              <span>{section.photos.length} kuvaa</span>
            </header>
            <div className="photo-grid">
              {section.photos.map((photo) => {
                const reactionsForPhoto = allReactions[photo.id] ?? [];
                const commentCount = allCommentCounts[photo.id] ?? 0;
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
                    {photo.photo_thumb_url ? (
                      <img src={photo.photo_thumb_url} alt={formatPhotoDate(photo.photo_date)} loading="lazy" decoding="async" />
                    ) : (
                      <div className="photo-placeholder">Ladataan…</div>
                    )}
                    {(reactionBadges.length > 0 || commentCount > 0) && (
                      <div className="photo-badges overlay">
                        {reactionBadges}
                        {commentCount > 0 && <span className="badge">💬 {commentCount}</span>}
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
          <p>Perheen yhteinen kuvapäiväkirja</p>

          <label className="field-label">Valitse vauva</label>
          <select
            className="input"
            value={selectedBabyId}
            onChange={(e) => {
              setSelectedBabyId(e.target.value);
              setPinError(null);
            }}
            disabled={babiesLoading || babies.length === 0}
          >
            {babiesLoading ? (
              <option>Ladataan vauvoja...</option>
            ) : babies.length === 0 ? (
              <option>Vauvoja ei löytynyt</option>
            ) : (
              babies.map((baby) => (
                <option key={baby.id} value={baby.id}>
                  {baby.name}
                </option>
              ))
            )}
          </select>

          <label className="field-label">PIN</label>
          <input
            className="input"
            type="password"
            inputMode="numeric"
            pattern="[0-9]*"
            value={pinInput}
            onChange={(e) => {
              setPinInput(e.target.value);
              setPinError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleUnlock();
            }}
            placeholder="••••"
          />

          {pinError && <div className="error-text">{pinError}</div>}

          <button className="primary-btn" onClick={() => void handleUnlock()} disabled={babiesLoading || !selectedBabyId}>
            Kirjaudu sisään
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <div className="topbar-title">iMiisa</div>
          <div className="topbar-subtitle">{currentBaby?.name ?? "Päiväkirja"}</div>
        </div>
        <div className="topbar-actions">
          <button
            className="profile-icon-btn"
            aria-label="Profiilivalikko"
            onClick={() => setProfileMenuOpen((prev) => !prev)}
          >
            👤
          </button>
          {profileMenuOpen && (
            <div className="profile-menu">
              <button className="profile-menu-item" onClick={openNameDialog}>
                Vaihda kommenttinimi
              </button>
              <button className="profile-menu-item" onClick={logout}>
                Kirjaudu ulos
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="content">
        <section className="upload-card">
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
          <input ref={fileInputRef} className="hidden-input" type="file" accept="image/*" onChange={onFileSelected} />
          {photoMessage && <div className="success-text">{photoMessage}</div>}
          {photoError && <div className="error-text">{photoError}</div>}
        </section>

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
              <span className="tab-icon" aria-hidden="true">
                ✦
              </span>
              <span className="tab-label">Muistot</span>
            </span>
          </button>
        </nav>

        {renderGallery()}
      </main>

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
              <div className="viewer-actions">
                <button className={`favorite-icon-btn ${currentPhoto.is_favorite ? "active" : ""}`} onClick={() => void toggleFavorite(currentPhoto)}>
                  {currentPhoto.is_favorite ? "❤️" : "♡"}
                </button>
                <button className="chip-btn" onClick={() => setMemoryPickerOpen((prev) => !prev)}>
                  {memoryPickerOpen ? "Sulje muistovalikko" : "📝 Muisto"}
                </button>
                <button className="chip-btn danger" onClick={() => setDeleteConfirmOpen(true)}>
                  Poista kuva
                </button>
              </div>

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
                  const reacted = reactions.some((r) => r.emoji === emoji);
                  const count = reactions.filter((r) => r.emoji === emoji).length;
                  return (
                    <button
                      key={emoji}
                      className={`reaction-btn ${reacted ? "active" : ""}`}
                      onClick={() => void toggleReaction(currentPhoto.id, emoji)}
                    >
                      <span>{emoji}</span>
                      {count > 0 && <span>{count}</span>}
                    </button>
                  );
                })}
              </div>
              {reactionError && <div className="error-text">{reactionError}</div>}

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
