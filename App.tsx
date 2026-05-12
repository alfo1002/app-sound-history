import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import Slider from "@react-native-community/slider";
import { StatusBar } from "expo-status-bar";
import * as DocumentPicker from "expo-document-picker";
import { Audio, AVPlaybackStatus } from "expo-av";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { PLAYBACK_SPEEDS } from "./src/constants/speeds";
import {
  AudioHistoryItem,
  clearAudioHistory,
  getAudioHistory,
  persistPickedAudio,
  removeAudioHistoryItem,
  updateAudioProgress,
  upsertAudioHistoryItem
} from "./src/storage/audioLibrary";
import { formatMillis, parseTimeToMillis } from "./src/utils/time";

type PlayerState = {
  positionMillis: number;
  durationMillis: number;
  isPlaying: boolean;
  isBuffering: boolean;
};

const initialPlayerState: PlayerState = {
  positionMillis: 0,
  durationMillis: 0,
  isPlaying: false,
  isBuffering: false
};

export default function App() {
  const soundRef = useRef<Audio.Sound | null>(null);
  const currentAudioRef = useRef<AudioHistoryItem | null>(null);
  const lastSavedAtRef = useRef(0);
  const [history, setHistory] = useState<AudioHistoryItem[]>([]);
  const [currentAudio, setCurrentAudio] = useState<AudioHistoryItem | null>(
    null
  );
  const [playerState, setPlayerState] = useState(initialPlayerState);
  const [isLoading, setIsLoading] = useState(true);
  const [isPreparingAudio, setIsPreparingAudio] = useState(false);
  const [manualHours, setManualHours] = useState("");
  const [manualMinutes, setManualMinutes] = useState("");
  const [manualSeconds, setManualSeconds] = useState("");

  const refreshHistory = useCallback(async () => {
    const storedHistory = await getAudioHistory();
    setHistory(storedHistory);
  }, []);

  useEffect(() => {
    const boot = async () => {
      await Audio.setAudioModeAsync({
        playsInSilentModeIOS: true,
        staysActiveInBackground: true,
        shouldDuckAndroid: true
      });
      await refreshHistory();
      setIsLoading(false);
    };

    boot();

    return () => {
      soundRef.current?.unloadAsync();
    };
  }, [refreshHistory]);

  useEffect(() => {
    currentAudioRef.current = currentAudio;
  }, [currentAudio]);

  const saveCurrentProgress = useCallback(async () => {
    const activeAudio = currentAudioRef.current;
    const sound = soundRef.current;

    if (!activeAudio || !sound) {
      return;
    }

    const status = await sound.getStatusAsync();
    if (!status.isLoaded) {
      return;
    }

    const nextHistory = await updateAudioProgress(activeAudio.id, {
      durationMillis: status.durationMillis ?? activeAudio.durationMillis,
      positionMillis: status.positionMillis,
      playbackRate: status.rate ?? activeAudio.playbackRate
    });
    setHistory(nextHistory);
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", async () => {
      await saveCurrentProgress();
    });

    return () => {
      subscription.remove();
    };
  }, [saveCurrentProgress]);

  const onPlaybackStatusUpdate = useCallback((status: AVPlaybackStatus) => {
    if (!status.isLoaded) {
      return;
    }

    const activeAudio = currentAudioRef.current;
    const durationMillis = status.durationMillis ?? 0;
    const positionMillis = status.didJustFinish
      ? durationMillis
      : status.positionMillis;

    setPlayerState({
      durationMillis,
      positionMillis,
      isPlaying: status.isPlaying,
      isBuffering: status.isBuffering
    });

    if (!activeAudio) {
      return;
    }

    const now = Date.now();
    if (now - lastSavedAtRef.current < 1500 && !status.didJustFinish) {
      return;
    }

    lastSavedAtRef.current = now;
    updateAudioProgress(activeAudio.id, {
      durationMillis,
      positionMillis,
      playbackRate: status.rate ?? activeAudio.playbackRate
    }).then(setHistory);
  }, []);

  const loadAudio = useCallback(
    async (audioItem: AudioHistoryItem, shouldPlay = true) => {
      setIsPreparingAudio(true);
      await saveCurrentProgress();
      await soundRef.current?.unloadAsync();

      const { sound, status } = await Audio.Sound.createAsync(
        { uri: audioItem.uri },
        {
          positionMillis: audioItem.positionMillis,
          progressUpdateIntervalMillis: 500,
          rate: audioItem.playbackRate,
          shouldCorrectPitch: true,
          shouldPlay
        },
        onPlaybackStatusUpdate
      );

      soundRef.current = sound;
      currentAudioRef.current = audioItem;
      setCurrentAudio(audioItem);

      if (status.isLoaded) {
        setPlayerState({
          durationMillis: status.durationMillis ?? audioItem.durationMillis,
          positionMillis: status.positionMillis,
          isPlaying: status.isPlaying,
          isBuffering: status.isBuffering
        });
      }

      setIsPreparingAudio(false);
    },
    [onPlaybackStatusUpdate, saveCurrentProgress]
  );

  const pickAudio = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
      type: ["audio/*"]
    });

    if (result.canceled || !result.assets?.[0]) {
      return;
    }

    try {
      setIsPreparingAudio(true);
      const asset = result.assets[0];
      const storedAudio = await persistPickedAudio({
        name: asset.name,
        uri: asset.uri,
        mimeType: asset.mimeType,
        size: asset.size
      });
      const nextHistory = await upsertAudioHistoryItem(storedAudio);
      setHistory(nextHistory);
      await loadAudio(storedAudio, true);
    } catch (error) {
      Alert.alert(
        "No se pudo abrir el audio",
        "Intenta seleccionar otro archivo o revisa los permisos del documento."
      );
      setIsPreparingAudio(false);
    }
  };

  const togglePlayback = async () => {
    const sound = soundRef.current;
    if (!sound) {
      return;
    }

    const status = await sound.getStatusAsync();
    if (!status.isLoaded) {
      return;
    }

    if (status.isPlaying) {
      await sound.pauseAsync();
      await saveCurrentProgress();
    } else {
      await sound.playAsync();
    }
  };

  const seekTo = async (positionMillis: number) => {
    const sound = soundRef.current;
    if (!sound || !currentAudio) {
      return;
    }

    const clampedPosition = Math.min(
      Math.max(0, positionMillis),
      playerState.durationMillis || positionMillis
    );

    await sound.setPositionAsync(clampedPosition);
    const nextHistory = await updateAudioProgress(currentAudio.id, {
      positionMillis: clampedPosition,
      durationMillis: playerState.durationMillis
    });
    setHistory(nextHistory);
  };

  const changeSpeed = async (speed: number) => {
    const sound = soundRef.current;
    if (!sound || !currentAudio) {
      return;
    }

    await sound.setRateAsync(speed, true);
    const nextAudio = { ...currentAudio, playbackRate: speed };
    currentAudioRef.current = nextAudio;
    setCurrentAudio(nextAudio);
    const nextHistory = await updateAudioProgress(currentAudio.id, {
      playbackRate: speed,
      positionMillis: playerState.positionMillis,
      durationMillis: playerState.durationMillis
    });
    setHistory(nextHistory);
  };

  const stopActiveAudio = async () => {
    await soundRef.current?.unloadAsync();
    soundRef.current = null;
    currentAudioRef.current = null;
    setCurrentAudio(null);
    setPlayerState(initialPlayerState);
  };

  const confirmDeleteAudio = (audioItem: AudioHistoryItem) => {
    Alert.alert(
      "Borrar audio del historial",
      `Se eliminara "${audioItem.name}" del historial.`,
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Borrar",
          style: "destructive",
          onPress: async () => {
            if (currentAudioRef.current?.id === audioItem.id) {
              await stopActiveAudio();
            }

            const nextHistory = await removeAudioHistoryItem(audioItem.id);
            setHistory(nextHistory);
          }
        }
      ]
    );
  };

  const confirmClearHistory = () => {
    Alert.alert(
      "Borrar todo el historial",
      "Se eliminaran todos los audios guardados y sus posiciones de reproduccion.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Borrar todo",
          style: "destructive",
          onPress: async () => {
            await stopActiveAudio();
            const nextHistory = await clearAudioHistory();
            setHistory(nextHistory);
          }
        }
      ]
    );
  };

  const applyManualTime = async () => {
    const nextPosition = parseTimeToMillis(
      manualHours,
      manualMinutes,
      manualSeconds
    );
    await seekTo(nextPosition);
  };

  const progressPercent =
    playerState.durationMillis > 0
      ? Math.min(
          100,
          Math.round(
            (playerState.positionMillis / playerState.durationMillis) * 100
          )
        )
      : 0;

  return (
    <SafeAreaProvider>
      <SafeAreaView edges={["top", "left", "right"]} style={styles.safeArea}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={styles.container}>
          <View style={styles.header}>
            <View>
              <Text style={styles.brand}>ReadHistory</Text>
              <Text style={styles.subtitle}>Audiolibros largos, sin perder el hilo.</Text>
            </View>
            {isPreparingAudio ? <ActivityIndicator color="#2f6f73" /> : null}
          </View>

        <Pressable style={styles.primaryButton} onPress={pickAudio}>
          <Text style={styles.primaryButtonText}>Buscar audio nuevo</Text>
        </Pressable>

        <View style={styles.playerPanel}>
          <Text style={styles.sectionTitle}>Reproduccion actual</Text>
          {currentAudio ? (
            <>
              <Text numberOfLines={2} style={styles.currentTitle}>
                {currentAudio.name}
              </Text>
              <Text style={styles.progressLabel}>
                {formatMillis(playerState.positionMillis)} /{" "}
                {formatMillis(playerState.durationMillis)} · {progressPercent}%
              </Text>

              <Slider
                disabled={!playerState.durationMillis}
                maximumTrackTintColor="#d8ded9"
                maximumValue={playerState.durationMillis || 1}
                minimumTrackTintColor="#2f6f73"
                minimumValue={0}
                onSlidingComplete={seekTo}
                thumbTintColor="#22575a"
                value={playerState.positionMillis}
              />

              <View style={styles.playbackRow}>
                <Pressable
                  style={styles.secondaryButton}
                  onPress={() => seekTo(playerState.positionMillis - 30000)}
                >
                  <Text style={styles.secondaryButtonText}>-30s</Text>
                </Pressable>
                <Pressable style={styles.playButton} onPress={togglePlayback}>
                  <Text style={styles.playButtonText}>
                    {playerState.isPlaying ? "Pausar" : "Continuar"}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.secondaryButton}
                  onPress={() => seekTo(playerState.positionMillis + 30000)}
                >
                  <Text style={styles.secondaryButtonText}>+30s</Text>
                </Pressable>
              </View>

              <Text style={styles.controlLabel}>Velocidad</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.speedList}
              >
                {PLAYBACK_SPEEDS.map((speed) => {
                  const isActive = currentAudio.playbackRate === speed;
                  return (
                    <Pressable
                      key={speed}
                      style={[
                        styles.speedButton,
                        isActive ? styles.speedButtonActive : null
                      ]}
                      onPress={() => changeSpeed(speed)}
                    >
                      <Text
                        style={[
                          styles.speedButtonText,
                          isActive ? styles.speedButtonTextActive : null
                        ]}
                      >
                        {speed}x
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              <Text style={styles.controlLabel}>Ir a una hora exacta</Text>
              <View style={styles.manualTimeRow}>
                <TextInput
                  keyboardType="number-pad"
                  maxLength={3}
                  onChangeText={setManualHours}
                  placeholder="HH"
                  style={styles.timeInput}
                  value={manualHours}
                />
                <TextInput
                  keyboardType="number-pad"
                  maxLength={2}
                  onChangeText={setManualMinutes}
                  placeholder="MM"
                  style={styles.timeInput}
                  value={manualMinutes}
                />
                <TextInput
                  keyboardType="number-pad"
                  maxLength={2}
                  onChangeText={setManualSeconds}
                  placeholder="SS"
                  style={styles.timeInput}
                  value={manualSeconds}
                />
                <Pressable style={styles.goButton} onPress={applyManualTime}>
                  <Text style={styles.goButtonText}>Ir</Text>
                </Pressable>
              </View>

              {playerState.isBuffering ? (
                <Text style={styles.bufferingText}>Cargando audio...</Text>
              ) : null}
            </>
          ) : (
            <Text style={styles.emptyText}>
              Selecciona un audio para comenzar. Al volver, aparecera aqui
              exactamente donde lo dejaste.
            </Text>
          )}
        </View>

        <View style={styles.historyHeader}>
          <Text style={styles.sectionTitle}>Historial</Text>
          <View style={styles.historyHeaderActions}>
            <Text style={styles.historyCount}>{history.length} audios</Text>
            {history.length > 0 ? (
              <Pressable
                style={styles.clearHistoryButton}
                onPress={confirmClearHistory}
              >
                <Text style={styles.clearHistoryButtonText}>Borrar todo</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {isLoading ? (
          <ActivityIndicator color="#2f6f73" />
        ) : history.length === 0 ? (
          <Text style={styles.emptyHistory}>
            Aun no hay audios guardados. El historial se crea automaticamente
            cuando abres tu primer audiolibro.
          </Text>
        ) : (
          history.map((item) => {
            const isActive = currentAudio?.id === item.id;
            const percent =
              item.durationMillis > 0
                ? Math.round((item.positionMillis / item.durationMillis) * 100)
                : 0;

            return (
              <Pressable
                key={item.id}
                style={[styles.historyItem, isActive ? styles.activeItem : null]}
                onPress={() => loadAudio(item, true)}
              >
                <View style={styles.historyItemTop}>
                  <Text numberOfLines={2} style={styles.historyTitle}>
                    {item.name}
                  </Text>
                  <View style={styles.historyItemActions}>
                    <Text style={styles.rateTag}>{item.playbackRate}x</Text>
                    <Pressable
                      style={styles.deleteButton}
                      onPress={(event) => {
                        event.stopPropagation();
                        confirmDeleteAudio(item);
                      }}
                    >
                      <Text style={styles.deleteButtonText}>Borrar</Text>
                    </Pressable>
                  </View>
                </View>
                <Text style={styles.historyMeta}>
                  Quedaste en {formatMillis(item.positionMillis)} de{" "}
                  {formatMillis(item.durationMillis)} · {percent}%
                </Text>
                <Text style={styles.historyDate}>
                  Ultima escucha: {new Date(item.updatedAt).toLocaleString()}
                </Text>
              </Pressable>
            );
          })
        )}

        <View style={styles.footerContainer}>
          <Text style={styles.footerText}>Desarrollado por</Text>
          <Text style={styles.footerBrand}>wreyes</Text>
        </View>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#eef2ef"
  },
  container: {
    padding: 20,
    paddingTop: 1,
    paddingBottom: 40
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 18
  },
  brand: {
    color: "#153b3d",
    fontSize: 32,
    fontWeight: "800"
  },
  subtitle: {
    color: "#526564",
    fontSize: 15,
    marginTop: 4
  },
  primaryButton: {
    alignItems: "center",
    backgroundColor: "#2f6f73",
    borderRadius: 8,
    marginBottom: 18,
    paddingVertical: 16
  },
  primaryButtonText: {
    color: "#ffffff",
    fontSize: 17,
    fontWeight: "800"
  },
  playerPanel: {
    backgroundColor: "#fbfcfa",
    borderColor: "#dce4df",
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 22,
    padding: 18
  },
  sectionTitle: {
    color: "#153b3d",
    fontSize: 18,
    fontWeight: "800"
  },
  currentTitle: {
    color: "#213736",
    fontSize: 20,
    fontWeight: "800",
    marginTop: 14
  },
  progressLabel: {
    color: "#526564",
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    marginTop: 10
  },
  playbackRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
    marginTop: 12
  },
  playButton: {
    alignItems: "center",
    backgroundColor: "#153b3d",
    borderRadius: 8,
    flex: 1,
    paddingVertical: 14
  },
  playButtonText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "800"
  },
  secondaryButton: {
    alignItems: "center",
    backgroundColor: "#e3ebe7",
    borderRadius: 8,
    minWidth: 70,
    paddingVertical: 14
  },
  secondaryButtonText: {
    color: "#153b3d",
    fontSize: 15,
    fontWeight: "800"
  },
  controlLabel: {
    color: "#344a49",
    fontSize: 15,
    fontWeight: "800",
    marginTop: 18
  },
  speedList: {
    gap: 8,
    paddingVertical: 10
  },
  speedButton: {
    backgroundColor: "#e8eeea",
    borderColor: "#d7e1db",
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10
  },
  speedButtonActive: {
    backgroundColor: "#2f6f73",
    borderColor: "#2f6f73"
  },
  speedButtonText: {
    color: "#153b3d",
    fontWeight: "800"
  },
  speedButtonTextActive: {
    color: "#ffffff"
  },
  manualTimeRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginTop: 10
  },
  timeInput: {
    backgroundColor: "#ffffff",
    borderColor: "#cfd9d4",
    borderRadius: 8,
    borderWidth: 1,
    color: "#153b3d",
    flex: 1,
    fontSize: 16,
    fontVariant: ["tabular-nums"],
    paddingHorizontal: 12,
    paddingVertical: 12,
    textAlign: "center"
  },
  goButton: {
    alignItems: "center",
    backgroundColor: "#d49a42",
    borderRadius: 8,
    minWidth: 56,
    paddingVertical: 13
  },
  goButtonText: {
    color: "#152322",
    fontSize: 16,
    fontWeight: "900"
  },
  bufferingText: {
    color: "#8a621b",
    marginTop: 12
  },
  emptyText: {
    color: "#526564",
    fontSize: 15,
    lineHeight: 22,
    marginTop: 14
  },
  historyHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 10
  },
  historyHeaderActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10
  },
  historyCount: {
    color: "#526564",
    fontSize: 14,
    fontWeight: "700"
  },
  clearHistoryButton: {
    backgroundColor: "#f0dfd9",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7
  },
  clearHistoryButtonText: {
    color: "#8b3326",
    fontSize: 13,
    fontWeight: "900"
  },
  emptyHistory: {
    color: "#526564",
    lineHeight: 22
  },
  historyItem: {
    backgroundColor: "#fbfcfa",
    borderColor: "#dce4df",
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 10,
    padding: 15
  },
  activeItem: {
    borderColor: "#2f6f73",
    borderWidth: 2
  },
  historyItemTop: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between"
  },
  historyItemActions: {
    alignItems: "flex-end",
    gap: 8
  },
  historyTitle: {
    color: "#213736",
    flex: 1,
    fontSize: 16,
    fontWeight: "800"
  },
  rateTag: {
    backgroundColor: "#e3ebe7",
    borderRadius: 6,
    color: "#153b3d",
    fontSize: 13,
    fontWeight: "900",
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4
  },
  deleteButton: {
    backgroundColor: "#f0dfd9",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7
  },
  deleteButtonText: {
    color: "#8b3326",
    fontSize: 12,
    fontWeight: "900"
  },
  historyMeta: {
    color: "#3f5554",
    fontSize: 14,
    fontVariant: ["tabular-nums"],
    marginTop: 8
  },
  historyDate: {
    color: "#70817e",
    fontSize: 12,
    marginTop: 6
  },
  footerContainer: {
    alignItems: "center",
    borderTopColor: "#dce4df",
    borderTopWidth: 1,
    justifyContent: "center",
    marginTop: 40,
    paddingVertical: 28
  },
  footerText: {
    color: "#526564",
    fontSize: 10,
    fontWeight: "500",
    marginBottom: 4
  },
  footerBrand: {
    color: "#153b3d",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1,
    marginBottom: 8
  },
  footerSubtext: {
    color: "#70817e",
    fontSize: 12,
    fontStyle: "italic",
    marginTop: 6
  }
});
