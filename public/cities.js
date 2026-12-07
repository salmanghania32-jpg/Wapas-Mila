// Pakistan provinces and cities. Used by the signup form, the admin panel,
// the server and the seed script (one single source of truth).
// Only cities that the Super Admin ENABLES (stored in Firestore) can be used to register.

export const COUNTRY = "Pakistan";
export const LAUNCH_CITY = { name: "Shorkot", province: "Punjab", country: "Pakistan" };

export const CITY_DATA = {
  "Punjab": ["Lahore","Faisalabad","Rawalpindi","Multan","Gujranwala","Sialkot","Bahawalpur","Sargodha","Sheikhupura","Jhang","Gujrat","Kasur","Rahim Yar Khan","Sahiwal","Okara","Wah Cantonment","Dera Ghazi Khan","Mandi Bahauddin","Chiniot","Hafizabad","Kamoke","Burewala","Jhelum","Khanewal","Muzaffargarh","Layyah","Narowal","Attock","Toba Tek Singh","Vehari","Bhakkar","Mianwali","Pakpattan","Lodhran","Khushab","Chakwal","Rajanpur","Nankana Sahib","Shorkot","Kot Addu","Gojra","Samundri","Jaranwala","Arifwala","Haroonabad","Kamalia","Bahawalnagar","Murree","Mailsi","Ahmedpur East","Sadiqabad","Khanpur","Taxila","Daska","Wazirabad","Pattoki","Chishtian","Hasilpur","Kabirwala"],
  "Sindh": ["Karachi","Hyderabad","Sukkur","Larkana","Nawabshah","Mirpur Khas","Jacobabad","Shikarpur","Khairpur","Dadu","Thatta","Badin","Tando Allahyar","Tando Muhammad Khan","Kotri","Umerkot","Sanghar","Ghotki","Jamshoro","Kandhkot"],
  "Khyber Pakhtunkhwa": ["Peshawar","Mardan","Mingora","Abbottabad","Kohat","Dera Ismail Khan","Swabi","Nowshera","Charsadda","Mansehra","Bannu","Haripur","Chitral","Dir","Hangu","Karak","Lakki Marwat","Tank","Battagram","Timergara"],
  "Balochistan": ["Quetta","Gwadar","Turbat","Khuzdar","Chaman","Sibi","Zhob","Loralai","Dera Murad Jamali","Hub","Kalat","Mastung","Nushki","Panjgur","Pishin"],
  "Islamabad Capital Territory": ["Islamabad"],
  "Gilgit-Baltistan": ["Gilgit","Skardu","Hunza","Chilas","Ghizer","Khaplu"],
  "Azad Jammu & Kashmir": ["Muzaffarabad","Mirpur","Kotli","Bagh","Rawalakot","Bhimber","Neelum","Pallandri"]
};

export const PROVINCES = Object.keys(CITY_DATA);

// Stable document id for a city, e.g. "pakistan-punjab-shorkot"
export function cityId(country, province, name) {
  return [country, province, name]
    .map(s => String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""))
    .join("-");
}
