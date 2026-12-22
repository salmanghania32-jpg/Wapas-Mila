// Pakistan provinces, cities, and districts. Single source of truth used by
// the signup form, workspace, lost-found, admin panel, Cloudflare Worker, and Express server.
// All Pakistan is ON by default so users anywhere in Pakistan can enter their own
// city and district immediately. Admin can manually turn All Pakistan OFF or disable
// individual cities/locations anytime from the Admin Panel.

export const COUNTRY = "Pakistan";
export const DEFAULT_ALL_PAKISTAN_ENABLED = true;
export const LAUNCH_CITY = { name: "Shorkot", district: "Jhang", province: "Punjab", country: "Pakistan" };

export const CITY_DATA = {
  "Punjab": ["Lahore","Faisalabad","Rawalpindi","Multan","Gujranwala","Sialkot","Bahawalpur","Sargodha","Sheikhupura","Jhang","Gujrat","Kasur","Rahim Yar Khan","Sahiwal","Okara","Wah Cantonment","Dera Ghazi Khan","Mandi Bahauddin","Chiniot","Hafizabad","Kamoke","Burewala","Jhelum","Khanewal","Muzaffargarh","Layyah","Narowal","Attock","Toba Tek Singh","Vehari","Bhakkar","Mianwali","Pakpattan","Lodhran","Khushab","Chakwal","Rajanpur","Nankana Sahib","Shorkot","Kot Addu","Gojra","Samundri","Jaranwala","Arifwala","Haroonabad","Kamalia","Bahawalnagar","Murree","Mailsi","Ahmedpur East","Sadiqabad","Khanpur","Taxila","Daska","Wazirabad","Pattoki","Chishtian","Hasilpur","Kabirwala","Talagang","Chunian","Renala Khurd","Dipalpur","Bhalwal","Sillanwali","Shahpur","Jauharabad","Noorpur Thal","Qaidabad","Pind Dadan Khan","Sohawa","Dina","Lalamusa","Kharian","Sara-e-Alamgir","Sambrial","Pasrur","Shakargarh","Zafarwal","Sangla Hill","Shahkot","Narang Mandi","Ferozewala","Muridke","Sharaqpur","Safdarabad","Pindi Bhattian","Jalalpur Bhattian","Sukheke","Mian Channu","Jahanian","Abdul Hakim","Dunya Pur","Kahror Pacca","Jalalpur Pirwala","Shujabad","Alipur","Jatoi","Sanawan","Taunsa","Kot Chutta","Jampur","Fazilpur","Rojhan","Karor Lal Esan","Chobara","Darya Khan","Mankera","Kallur Kot","Piplan","Isa Khel","Pir Mahal","Ahmadpur Sial","Fort Abbas","Minchinabad","Yazman","Liaquatpur","Donga Bonga"],
  "Sindh": ["Karachi","Hyderabad","Sukkur","Larkana","Nawabshah","Mirpur Khas","Jacobabad","Shikarpur","Khairpur","Dadu","Thatta","Badin","Tando Allahyar","Tando Muhammad Khan","Kotri","Umerkot","Sanghar","Ghotki","Jamshoro","Kandhkot","Sehwan","Matiari","Hala","Tando Adam","Shahdadpur","Sinjhoro","Khipro","Sakrand","Moro","Naushahro Feroze","Kandiaro","Bhiria","Rato Dero","Shahdadkot","Qambar","Warah","Mehar","Khairpur Nathan Shah","Johi","Kashmore","Daharki","Mirpur Mathelo","Ubauro","Pano Aqil","Rohri","Gambat","Kot Diji","Pir Jo Goth","Sujawal","Mirpur Bathoro","Matli","Tando Bago","Golarchi","Digri","Kot Ghulam Muhammad","Kunri","Samaro","Mithi","Islamkot","Chachro","Nagarparkar","Diplo","Tando Jam"],
  "Khyber Pakhtunkhwa": ["Peshawar","Mardan","Mingora","Abbottabad","Kohat","Dera Ismail Khan","Swabi","Nowshera","Charsadda","Mansehra","Bannu","Haripur","Chitral","Dir","Hangu","Karak","Lakki Marwat","Tank","Battagram","Timergara","Saidu Sharif","Matta","Khwazakhela","Bahrain","Kalam","Barikot","Shangla","Alpuri","Buner","Daggar","Malakand","Batkhela","Takht-i-Bahi","Topi","Jehangira","Pabbi","Akora Khattak","Tangi","Shabqadar","Havelian","Balakot","Oghi","Ghazi","Khanpur","Baffa","Parachinar","Thall","Banda Daud Shah","Takht-e-Nasrati","Paharpur","Kulachi","Paroa","Daraban","Wana","Miran Shah","Sadda","Ghalanai","Landi Kotal","Jamrud","Bara","Khar"],
  "Balochistan": ["Quetta","Gwadar","Turbat","Khuzdar","Chaman","Sibi","Zhob","Loralai","Dera Murad Jamali","Hub","Kalat","Mastung","Nushki","Panjgur","Pishin","Pasni","Ormara","Jiwani","Surab","Wadh","Kech","Awaran","Lasbela","Uthal","Bela","Winder","Dera Bugti","Sui","Kohlu","Barkhan","Duki","Musakhel","Qila Saifullah","Qila Abdullah","Gulistan","Kuchlak","Mach","Bolan","Dhadar","Bhag","Jhatpat","Usta Muhammad","Sohbatpur","Gandawah","Jhal Magsi","Washuk","Kharan","Chagai","Dalbandin","Taftan","Ziarat","Harnai","Sanjawi","Hernai","Sherani"],
  "Islamabad Capital Territory": ["Islamabad","Rawat","Bhara Kahu","Tarnol","Golra","Sihala","Nilore","Sangjani"],
  "Gilgit-Baltistan": ["Gilgit","Skardu","Hunza","Chilas","Ghizer","Khaplu","Aliabad","Karimabad","Gahkuch","Shigar","Kharmang","Astore","Danyore","Jaglot","Darel","Tangir","Nagar","Sost","Gupis"],
  "Azad Jammu & Kashmir": ["Muzaffarabad","Mirpur","Kotli","Bagh","Rawalakot","Bhimber","Neelum","Pallandri","Hattian Bala","Athmuqam","Garhi Dupatta","Chakswari","Dadyal","Barnala","Samahni","Nakyal","Sehnsa","Charhoi","Dhirkot","Hajira","Abbaspur","Forward Kahuta","Trarkhel","Haveli","Mang","Sharda","Kel"]
};

export const DISTRICT_DATA = {
  "Punjab": ["Attock","Bahawalnagar","Bahawalpur","Bhakkar","Chakwal","Chiniot","Dera Ghazi Khan","Faisalabad","Gujranwala","Gujrat","Hafizabad","Jhang","Jhelum","Kasur","Khanewal","Khushab","Kot Addu","Lahore","Layyah","Lodhran","Mandi Bahauddin","Mianwali","Multan","Murree","Muzaffargarh","Nankana Sahib","Narowal","Okara","Pakpattan","Rahim Yar Khan","Rajanpur","Rawalpindi","Sahiwal","Sargodha","Sheikhupura","Sialkot","Talagang","Taunsa","Toba Tek Singh","Vehari","Wazirabad"],
  "Sindh": ["Badin","Dadu","Ghotki","Hyderabad","Jacobabad","Jamshoro","Karachi Central","Karachi East","Karachi South","Karachi West","Kashmore","Keamari","Khairpur","Korangi","Larkana","Malir","Matiari","Mirpur Khas","Naushahro Feroze","Qambar Shahdadkot","Sanghar","Shaheed Benazirabad","Shikarpur","Sujawal","Sukkur","Tando Allahyar","Tando Muhammad Khan","Tharparkar","Thatta","Umerkot"],
  "Khyber Pakhtunkhwa": ["Abbottabad","Bajaur","Bannu","Battagram","Buner","Charsadda","Dera Ismail Khan","Hangu","Haripur","Karak","Khyber","Kohat","Kohistan Lower","Kohistan Upper","Kolai-Palas","Kurram","Lakki Marwat","Lower Chitral","Lower Dir","Malakand","Mansehra","Mardan","Mohmand","North Waziristan","Nowshera","Orakzai","Peshawar","Shangla","South Waziristan Lower","South Waziristan Upper","Swabi","Swat","Tank","Torghar","Upper Chitral","Upper Dir"],
  "Balochistan": ["Awaran","Barkhan","Chagai","Chaman","Dera Bugti","Duki","Gwadar","Harnai","Hub","Jaffarabad","Jhal Magsi","Kachhi","Kalat","Kech","Kharan","Khuzdar","Killa Abdullah","Killa Saifullah","Kohlu","Lasbela","Loralai","Mastung","Musakhel","Nasirabad","Nushki","Panjgur","Pishin","Quetta","Sherani","Sibi","Sohbatpur","Surab","Usta Muhammad","Washuk","Zhob","Ziarat"],
  "Islamabad Capital Territory": ["Islamabad"],
  "Gilgit-Baltistan": ["Astore","Darel","Diamer","Ghanche","Ghizer","Gilgit","Gupis-Yasin","Hunza","Kharmang","Nagar","Roundu","Shigar","Skardu","Tangir"],
  "Azad Jammu & Kashmir": ["Bagh","Bhimber","Hattian Bala","Haveli","Kotli","Mirpur","Muzaffarabad","Neelum","Poonch","Sudhnoti"]
};

export const PROVINCES = Object.keys(CITY_DATA);

// Stable document id for a city, e.g. "pakistan-punjab-shorkot"
export function cityId(country, province, name) {
  return [country, province, name]
    .map(s => String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""))
    .join("-");
}

export function isAllPakistanEnabled(settings) {
  if (!settings || typeof settings !== "object") return DEFAULT_ALL_PAKISTAN_ENABLED;
  return settings.allPakistanEnabled !== false;
}

export function getAllPakistanDistricts(province = "") {
  if (province && Array.isArray(DISTRICT_DATA[province])) {
    return [...DISTRICT_DATA[province]];
  }
  return [...new Set(Object.values(DISTRICT_DATA).flat())].sort((a, b) => a.localeCompare(b));
}

export function getAllPakistanCities(province = "") {
  if (province && Array.isArray(CITY_DATA[province])) {
    return [...CITY_DATA[province]];
  }
  return [...new Set(Object.values(CITY_DATA).flat())].sort((a, b) => a.localeCompare(b));
}

export function mergeAllPakistanCities(firestoreCities = [], settings = null) {
  const allPkOn = isAllPakistanEnabled(settings);
  const byId = new Map();
  for (const row of Array.isArray(firestoreCities) ? firestoreCities : []) {
    if (!row || !row.id) continue;
    byId.set(row.id, {
      id: row.id,
      name: String(row.name || "").trim(),
      province: String(row.province || "").trim(),
      country: String(row.country || COUNTRY).trim() || COUNTRY,
      kind: String(row.kind || "City").trim() || "City",
      enabled: Boolean(row.enabled)
    });
  }
  for (const [province, list] of Object.entries(CITY_DATA)) {
    for (const name of list) {
      const id = cityId(COUNTRY, province, name);
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          name,
          province,
          country: COUNTRY,
          kind: "City",
          enabled: allPkOn
        });
      }
    }
  }
  return [...byId.values()].sort((a, b) =>
    Number(b.enabled) - Number(a.enabled)
    || a.province.localeCompare(b.province)
    || a.name.localeCompare(b.name)
  );
}
