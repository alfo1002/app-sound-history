import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";

const HISTORY_KEY = "readhistory.audioHistory.v1";
const AUDIO_DIR = `${FileSystem.documentDirectory ?? ""}readhistory-audios/`;

export type AudioHistoryItem = {
  id: string;
  name: string;
  uri: string;
  originalUri: string;
  mimeType?: string;
  size?: number;
  durationMillis: number;
  positionMillis: number;
  playbackRate: number;
  createdAt: string;
  updatedAt: string;
};

export type PickedAudio = {
  name: string;
  uri: string;
  mimeType?: string;
  size?: number;
};

const safeJsonParse = (value: string | null): AudioHistoryItem[] => {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const getAudioHistory = async () => {
  const rawHistory = await AsyncStorage.getItem(HISTORY_KEY);
  return safeJsonParse(rawHistory);
};

export const saveAudioHistory = async (history: AudioHistoryItem[]) => {
  await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(history));
};

export const upsertAudioHistoryItem = async (item: AudioHistoryItem) => {
  const history = await getAudioHistory();
  const nextHistory = [
    item,
    ...history.filter((existingItem) => existingItem.id !== item.id)
  ];
  await saveAudioHistory(nextHistory);
  return nextHistory;
};

export const updateAudioProgress = async (
  id: string,
  patch: Partial<
    Pick<
      AudioHistoryItem,
      "positionMillis" | "durationMillis" | "playbackRate" | "updatedAt"
    >
  >
) => {
  const history = await getAudioHistory();
  const nextHistory = history.map((item) =>
    item.id === id
      ? {
          ...item,
          ...patch,
          updatedAt: patch.updatedAt ?? new Date().toISOString()
        }
      : item
  );

  await saveAudioHistory(nextHistory);
  return nextHistory;
};

export const removeAudioHistoryItem = async (id: string) => {
  const history = await getAudioHistory();
  //const itemToRemove = history.find((item) => item.id === id);
  const nextHistory = history.filter((item) => item.id !== id);

  /*if (itemToRemove?.uri) {
    await FileSystem.deleteAsync(itemToRemove.uri, { idempotent: true });
  }*/

  await saveAudioHistory(nextHistory);
  return nextHistory;
};

export const clearAudioHistory = async () => {
  const history = await getAudioHistory();

  await Promise.all(
    history.map((item) =>
      item.uri
        ? FileSystem.deleteAsync(item.uri, { idempotent: true })
        : Promise.resolve()
    )
  );

  await saveAudioHistory([]);
  return [];
};

export const persistPickedAudio = async (
  pickedAudio: PickedAudio
): Promise<AudioHistoryItem> => {
  await FileSystem.makeDirectoryAsync(AUDIO_DIR, { intermediates: true });

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const extension = pickedAudio.name.includes(".")
    ? pickedAudio.name.split(".").pop()
    : "audio";
  const destinationUri = `${AUDIO_DIR}${id}.${extension}`;
  await FileSystem.copyAsync({
    from: pickedAudio.uri,
    to: destinationUri
  });

  const now = new Date().toISOString();
  return {
    id,
    name: pickedAudio.name,
    uri: destinationUri,
    originalUri: pickedAudio.uri,
    mimeType: pickedAudio.mimeType,
    size: pickedAudio.size,
    durationMillis: 0,
    positionMillis: 0,
    playbackRate: 1,
    createdAt: now,
    updatedAt: now
  };
};
