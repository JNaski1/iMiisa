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
  photo_url?: string;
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

  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerList, setViewerList] = useState<PhotoRecord[]>([]);
  const [viewerIndex, setViewerIndex] = useState(0);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const currentPhoto = viewerList[viewerIndex] ?? null;

  const [reactions, setReactions] = useState<PhotoReaction[]>([]);
  const [allReactions, setAllReactions] = useState<Record<string, PhotoReaction[]>>({});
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

  const [memoryDraft, setMemoryDraft] = useState("");
  const [memorySaving, setMemorySaving] = useState(false);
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

  useEffect(() => {
    if (!authenticated || !currentBabyId) return;
    void loadAllPhotos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated, currentBabyId]);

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

  async function getSignedUrlForPath(path: string) {
    const nowMs = Date.now();
    const cached = signedUrlCache.current.get(path);
    if (cached && cached.expiry > nowMs + 5 * 60 * 1000) return cached.url;

    try {
      const { data } = await supabase.storage.from("daily-photos").createSignedUrl(path, 60 * 60);
      const signed = data?.signedUrl ?? null;
      if (signed) {
        signedUrlCache.current.set(path, { url: signed, expiry: nowMs + 60 * 60 * 1000 });
      }
      return signed;
    } catch (error) {
      console.error("signed url error", error);
      return cached?.url ?? null;
    }
  }

  async function loadAllPhotos() {
    if (!currentBabyId) return;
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
        setPhotosLoading(false);
        return;
      }

      const rows = (data ?? []) as Array<Record<string, unknown>>;
      if (rows.length === 0) {
        setPhotos([]);
        setAllReactions({});
        setPhotosLoading(false);
        return;
      }

      const nowMs = Date.now();
      const ttl = 60 * 60;
      const uncachedPaths = rows
        .map((r) => String(r.photo_path ?? ""))
        .filter((path) => {
          if (!path) return false;
          const cached = signedUrlCache.current.get(path);
          return !cached || cached.expiry < nowMs + 5 * 60 * 1000;
        });

      if (uncachedPaths.length > 0) {
        try {
          const { data: signedRows } = await supabase.storage.from("daily-photos").createSignedUrls(uncachedPaths, ttl);
          (signedRows ?? []).forEach((row) => {
            if (row.signedUrl && row.path) {
              signedUrlCache.current.set(row.path, { url: row.signedUrl, expiry: nowMs + ttl * 1000 });
            }
          });
        } catch (error) {
          console.error("bulk signed url error", error);
        }
      }

      const mapped: PhotoRecord[] = rows.map((r) => {
        const path = String(r.photo_path ?? "");
        return {
          id: String(r.id),
          photo_date: String(r.photo_date),
          photo_path: path,
          photo_url: signedUrlCache.current.get(path)?.url,
          is_favorite: Boolean(r.is_favorite),
          memory_caption: typeof r.memory_caption === "string" ? r.memory_caption : null,
        };
      });

      setPhotos(mapped);
      await loadAllReactions(mapped.map((p) => p.id));
    } catch (error) {
      console.error("loadAllPhotos failed", error);
      setPhotos([]);
      setPhotoError("Kuvien lataus epäonnistui.");
    } finally {
      setPhotosLoading(false);
    }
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
    setComments((data ?? []) as PhotoComment[]);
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

      const signed = await getSignedUrlForPath(path);
      const fresh: PhotoRecord = {
        id: data?.id ?? "",
        photo_date: dateKey,
        photo_path: path,
        photo_url: signed ?? undefined,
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

  async function saveMemory(photo: PhotoRecord) {
    if (!currentBabyId) return;
    setPhotoError(null);
    setMemorySaving(true);
    const cleaned = memoryDraft.trim();

    const { error } = await supabase
      .from("daily_photos")
      .update({ memory_caption: cleaned ? cleaned : null })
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
      return;
    }

    setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, memory_caption: cleaned || null } : p)));
    setViewerList((prev) => prev.map((p) => (p.id === photo.id ? { ...p, memory_caption: cleaned || null } : p)));
  }

  function prepareViewerForPhoto(photo: PhotoRecord) {
    setDeleteConfirmOpen(false);
    setEditingCommentId(null);
    setDeleteCommentId(null);
    setCommentError(null);
    setReactionError(null);
    setMemoryDraft(photo.memory_caption ?? "");
    void loadComments(photo.id);
    void loadReactions(photo.id);
  }

  function openViewer(list: PhotoRecord[], index: number) {
    if (list.length === 0 || index < 0 || index >= list.length) return;
    const target = list[index];
    setViewerList(list);
    setViewerIndex(index);
    setViewerOpen(true);
    prepareViewerForPhoto(target);
  }

  function moveViewer(delta: number) {
    if (viewerList.length === 0) return;
    const next = viewerIndex + delta;
    if (next < 0 || next >= viewerList.length) return;
    const target = viewerList[next];
    setViewerIndex(next);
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
  const memoryPhotos = useMemo(
    () => photos.filter((p) => (p.memory_caption ?? "").trim().length > 0),
    [photos]
  );

  const activePhotos = activeTab === "photos" ? photos : activeTab === "favorites" ? favoritePhotos : memoryPhotos;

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
                const indexInActive = activePhotos.findIndex((p) => p.id === photo.id);
                return (
                  <button
                    key={photo.id}
                    className="photo-card"
                    onClick={() => openViewer(activePhotos, indexInActive)}
                  >
                    {photo.photo_url ? (
                      <img src={photo.photo_url} alt={formatPhotoDate(photo.photo_date)} loading="lazy" decoding="async" />
                    ) : (
                      <div className="photo-placeholder">Ladataan…</div>
                    )}
                    <div className="photo-meta">
                      <span>{formatPhotoDate(photo.photo_date)}</span>
                      <div className="photo-badges">
                        {photo.is_favorite && <span className="badge">❤️</span>}
                        {(photo.memory_caption ?? "").trim() && <span className="badge">📝</span>}
                        {reactionsForPhoto.length > 0 && <span className="badge">😊 {reactionsForPhoto.length}</span>}
                      </div>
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
              value={uploadDate}
              onChange={(e) => setUploadDate(e.target.value)}
            />
            <button className="primary-btn" onClick={onPickFile}>
              Valitse kuva
            </button>
          </div>
          <input ref={fileInputRef} className="hidden-input" type="file" accept="image/*" onChange={onFileSelected} />
          {photoMessage && <div className="success-text">{photoMessage}</div>}
          {photoError && <div className="error-text">{photoError}</div>}
        </section>

        <nav className="tabs">
          <button className={`tab-btn ${activeTab === "photos" ? "active" : ""}`} onClick={() => setActiveTab("photos")}>
            Kuvat
          </button>
          <button className={`tab-btn ${activeTab === "favorites" ? "active" : ""}`} onClick={() => setActiveTab("favorites")}>
            Suosikit
          </button>
          <button className={`tab-btn ${activeTab === "memories" ? "active" : ""}`} onClick={() => setActiveTab("memories")}>
            Muistot
          </button>
        </nav>

        {renderGallery()}
      </main>

      {viewerOpen && currentPhoto && (
        <div className="viewer-overlay">
          <div className="viewer-panel">
            <div className="viewer-image-wrap">
              {currentPhoto.photo_url ? (
                <img src={currentPhoto.photo_url} alt={formatPhotoDate(currentPhoto.photo_date)} className="viewer-image" />
              ) : (
                <div className="viewer-image placeholder">Ladataan…</div>
              )}
              <div className="viewer-topbar">
                <button className="viewer-nav" onClick={() => moveViewer(-1)} disabled={viewerIndex === 0}>
                  ←
                </button>
                <div className="viewer-date">{formatPhotoDate(currentPhoto.photo_date)}</div>
                <button
                  className="viewer-nav"
                  onClick={() => moveViewer(1)}
                  disabled={viewerIndex >= viewerList.length - 1}
                >
                  →
                </button>
              </div>
              <button className="viewer-close" onClick={() => setViewerOpen(false)}>
                Sulje
              </button>
            </div>

            <div className="viewer-body">
              <div className="viewer-actions">
                <button className="chip-btn" onClick={() => void toggleFavorite(currentPhoto)}>
                  {currentPhoto.is_favorite ? "Poista suosikeista" : "Lisää suosikiksi"}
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

              <div className="memory-box">
                <label className="field-label">Muisto (vapaaehtoinen)</label>
                <div className="memory-row">
                  <input
                    className="input"
                    value={memoryDraft}
                    onChange={(e) => setMemoryDraft(e.target.value)}
                    placeholder="Esim. Ensimmäinen hammas"
                  />
                  <button className="primary-btn" disabled={memorySaving} onClick={() => void saveMemory(currentPhoto)}>
                    Tallenna
                  </button>
                </div>
              </div>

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
