export function coarseCoordinates(position) {
  const { latitude, longitude } = position || {};
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
      || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return {
    latitude: Math.round(latitude * 10) / 10,
    longitude: Math.round(longitude * 10) / 10
  };
}

export function distanceKm(origin, destination) {
  if (!origin || !destination
      || !Number.isFinite(origin.latitude) || !Number.isFinite(origin.longitude)
      || !Number.isFinite(destination.latitude) || !Number.isFinite(destination.longitude)) return null;
  const radians = degrees => degrees * Math.PI / 180;
  const latitudeDelta = radians(destination.latitude - origin.latitude);
  const longitudeDelta = radians(destination.longitude - origin.longitude);
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(origin.latitude)) * Math.cos(radians(destination.latitude))
    * Math.sin(longitudeDelta / 2) ** 2;
  const boundedA = Math.min(1, Math.max(0, a));
  return 6371 * 2 * Math.atan2(Math.sqrt(boundedA), Math.sqrt(1 - boundedA));
}
