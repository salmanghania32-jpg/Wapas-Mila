// Run once:  npm run seed
// Creates every Pakistani province/city (Shorkot ENABLED, all others DISABLED)
// and the public website settings. Existing cities are never changed.
import { adminDb, FieldValue } from "../firebaseAdmin.js";
import { CITY_DATA, COUNTRY, LAUNCH_CITY, cityId } from "../../public/cities.js";

const existing = new Set((await adminDb.collection("cities").select().get()).docs.map(d => d.id));
let batch = adminDb.batch(), pending = 0, added = 0;

for (const [province, cities] of Object.entries(CITY_DATA)) {
  for (const name of cities) {
    const id = cityId(COUNTRY, province, name);
    if (existing.has(id)) continue;
    const enabled = name === LAUNCH_CITY.name && province === LAUNCH_CITY.province;
    batch.set(adminDb.doc("cities/" + id), {
      name, province, country: COUNTRY, enabled,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    });
    added++; pending++;
    if (pending === 400) { await batch.commit(); batch = adminDb.batch(); pending = 0; }
  }
}
if (pending) await batch.commit();

const settingsRef = adminDb.doc("website_settings/public");
if (!(await settingsRef.get()).exists) {
  await settingsRef.set({
    siteName: "Wapas Mila",
    tagline: "Jo kho jaye safar mein, usey raah dikhayein — har amanat ghar laute, har chehra muskuraye.",
    slogan: "Help People. Return Lost Items. Earn Rewards.",
    registrationOpen: true,
    countries: { [COUNTRY]: true },
    announcement: "",
    updatedAt: FieldValue.serverTimestamp()
  });
  console.log("Created website_settings/public");
}
console.log(`Done. Added ${added} cities (Shorkot is ENABLED, all others DISABLED).`);
process.exit(0);
