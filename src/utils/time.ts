export const formatMillis = (value: number) => {
  const totalSeconds = Math.max(0, Math.floor(value / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds]
    .map((part) => part.toString().padStart(2, "0"))
    .join(":");
};

export const parseTimeToMillis = (
  hours: string,
  minutes: string,
  seconds: string
) => {
  const parsedHours = Number(hours) || 0;
  const parsedMinutes = Number(minutes) || 0;
  const parsedSeconds = Number(seconds) || 0;
  return ((parsedHours * 3600 + parsedMinutes * 60 + parsedSeconds) * 1000);
};
