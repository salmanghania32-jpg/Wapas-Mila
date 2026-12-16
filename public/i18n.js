const translations = new Map(Object.entries({
  "Home": "صفحہ اول",
  "About": "تعارف",
  "Lost & Found": "گمشدہ اور ملی ہوئی اشیاء",
  "Heroes": "ہیروز",
  "Community": "کمیونٹی",
  "Community Feedback": "کمیونٹی رائے",
  "Login": "لاگ اِن",
  "Sign up": "اکاؤنٹ بنائیں",
  "User Workspace": "یوزر ورک اسپیس",
  "Workspace Settings": "ورک اسپیس ترتیبات",
  "Chat": "چیٹ",
  "Logout": "لاگ آؤٹ",
  "Search lost and found items": "گمشدہ اور ملی ہوئی اشیاء تلاش کریں",
  "Item, colour or city": "چیز، رنگ یا شہر",
  "Search": "تلاش کریں",
  "I Lost Something": "میری چیز گم ہوئی ہے",
  "I Found Something": "مجھے کوئی چیز ملی ہے",
  "Create an account": "اکاؤنٹ بنائیں",
  "Log in": "لاگ اِن",
  "Sign in": "لاگ اِن کریں",
  "Lost + Found": "گمشدہ + ملی ہوئی",
  "All categories": "تمام اقسام",
  "All cities": "تمام شہر",
  "Search title or color": "نام یا رنگ تلاش کریں",
  "Nearby radius": "قریبی تلاش کا دائرہ",
  "Find near me": "میرے قریب تلاش کریں",
  "Clear nearby": "قریبی فلٹر ہٹائیں",
  "Find visually similar photos": "ملتی جلتی تصاویر تلاش کریں",
  "Search by photo": "تصویر سے تلاش کریں",
  "Clear photo search": "تصویر کی تلاش ختم کریں",
  "Tag approximate event area": "واقعے کا تقریبی مقام شامل کریں",
  "Browse approved posts or submit a new lost/found item for Admin approval.": "منظور شدہ پوسٹس دیکھیں یا نئی گمشدہ/ملی ہوئی چیز منظوری کے لیے جمع کریں۔",
  "No approved posts found.": "کوئی منظور شدہ پوسٹ نہیں ملی۔",
  "Details": "تفصیلات",
  "Report": "رپورٹ",
  "Private chat": "نجی چیٹ",
  "Submit a post": "پوسٹ جمع کریں",
  "Post type": "پوسٹ کی قسم",
  "Category": "قسم",
  "Title": "عنوان",
  "Description": "تفصیل",
  "Brand": "برانڈ",
  "Color": "رنگ",
  "City": "شہر",
  "Province": "صوبہ",
  "Approximate location": "تقریبی مقام",
  "Area or landmark only": "صرف علاقہ یا مشہور جگہ",
  "Private exact location / clues (owner and Admin only)": "اصل مقام / اشارے (صرف مالک اور ایڈمن)",
  "Event date": "واقعے کی تاریخ",
  "Photos (optional, up to 5)": "تصاویر (اختیاری، زیادہ سے زیادہ 5)",
  "Submit for approval": "منظوری کے لیے جمع کریں",
  "Only approved verified users can submit posts.": "صرف منظور شدہ اور تصدیق شدہ صارف پوسٹ جمع کر سکتے ہیں۔",
  "This item link is incomplete.": "اس چیز کا لنک نامکمل ہے۔",
  "Back to Lost & Found": "گمشدہ/ملی ہوئی اشیاء پر واپس",
  "Item details - Wapas Mila": "چیز کی تفصیلات - واپس ملا",
  "Not provided": "درج نہیں",
  "Approximate area": "تقریبی علاقہ",
  "Post status": "پوسٹ کی حالت",
  "APPROVED": "منظور شدہ",
  "Exact location and ownership clues are private. Confirm item details through Wapas Mila chat.": "اصل مقام اور ملکیت کے اشارے نجی ہیں۔ تفصیلات واپس ملا چیٹ میں تصدیق کریں۔",
  "Start private chat": "نجی چیٹ شروع کریں",
  "Report this post": "اس پوسٹ کی رپورٹ کریں",
  "Share safely on WhatsApp": "واٹس ایپ پر محفوظ طریقے سے شیئر کریں",
  "Sign in with an approved account to start a chat.": "چیٹ کے لیے منظور شدہ اکاؤنٹ سے لاگ اِن کریں۔",
  "Sign in with an approved account to report a post.": "رپورٹ کے لیے منظور شدہ اکاؤنٹ سے لاگ اِن کریں۔",
  "Could not load this item.": "یہ چیز لوڈ نہیں ہو سکی۔",
  "Admin panel": "ایڈمن پینل",
  "Dashboard": "ڈیش بورڈ",
  "Users": "صارفین",
  "Expired": "میعاد ختم",
  "Reports & Appeals": "رپورٹس اور اپیلیں",
  "Heroes & Rewards": "ہیروز اور انعامات",
  "Cities": "شہر",
  "Website Settings": "ویب سائٹ کی ترتیبات",
  "Activity Log": "سرگرمیوں کا ریکارڈ",
  "Lock & sign out": "لاک کریں اور لاگ آؤٹ",
  "Overview": "جائزہ",
  "Pending users": "زیرِ التوا صارفین",
  "Refresh overview": "جائزہ تازہ کریں",
  "Export summary CSV": "خلاصہ CSV برآمد کریں",
  "Lost & Found moderation": "گمشدہ/ملی ہوئی پوسٹس کی نگرانی",
  "All posts": "تمام پوسٹس",
  "Search title, category or city": "عنوان، قسم یا شہر تلاش کریں",
  "Export filtered CSV": "فلٹر شدہ CSV برآمد کریں",
  "Reload": "دوبارہ لوڈ کریں",
  "Approve": "منظور کریں",
  "Reject": "مسترد کریں",
  "Block": "بلاک کریں",
  "Unblock": "بحال کریں",
  "Edit": "ترمیم",
  "View": "دیکھیں",
  "Previous": "پچھلا",
  "Next": "اگلا",
  "Sign in to see your conversations.": "اپنی گفتگو دیکھنے کے لیے لاگ اِن کریں۔",
  "Private conversation": "نجی گفتگو",
  "Confirm item returned": "واپسی کی تصدیق کریں",
  "My reports": "میری پوسٹس",
  "Notifications": "اطلاعات",
  "Return history and certificates": "واپسی کی تاریخ اور سرٹیفکیٹ",
  "Saved searches and in-app alerts": "محفوظ تلاش اور ایپ اطلاعات",
  "Item keywords": "چیز کے الفاظ",
  "Any type": "کوئی بھی قسم",
  "I am at the item event area and agree to share only a coarse location (about 11 km precision) for nearby search.": "میں واقعے کے مقام پر موجود ہوں اور قریبی تلاش کے لیے صرف تقریبی مقام (تقریباً 11 کلومیٹر درستگی) شیئر کرنے پر رضامند ہوں۔",
  "Lost": "گمشدہ",
  "Found": "ملی ہوئی",
  "Optional city": "شہر (اختیاری)",
  "Save search": "تلاش محفوظ کریں",
  "Email me when this saved search matches": "محفوظ تلاش سے میچ ملنے پر مجھے ای میل کریں",
  "Email alerts need private SMTP settings on the server.": "ای میل اطلاع کے لیے سرور پر نجی SMTP ترتیبات درکار ہیں۔",
  "Optional email alerts are available.": "اختیاری ای میل اطلاعات دستیاب ہیں۔",
  "Enable browser push alerts": "براؤزر پش اطلاعات فعال کریں",
  "Disable browser push alerts": "براؤزر پش اطلاعات بند کریں",
  "Optional. Requires Firebase Messaging setup and browser permission.": "اختیاری۔ Firebase Messaging سیٹ اپ اور براؤزر کی اجازت درکار ہے۔",
  "Browser push alerts are disabled.": "براؤزر پش اطلاعات بند ہیں۔",
  "Push alerts enabled on this browser.": "اس براؤزر پر پش اطلاعات فعال ہیں۔",
  "No reports yet": "ابھی کوئی پوسٹ نہیں",
  "Create a report": "پوسٹ بنائیں",
  "Check possible matches": "ممکنہ میچ دیکھیں",
  "No likely match found yet. We will notify you if a saved alert matches.": "ابھی ممکنہ میچ نہیں ملا۔ محفوظ تلاش سے میچ ملنے پر اطلاع دی جائے گی۔",
  "No notifications": "کوئی اطلاع نہیں",
  "Mark as read": "پڑھی ہوئی نشان زد کریں",
  "No return history yet": "واپسی کی کوئی تاریخ نہیں",
  "Remove": "ہٹائیں",
  "Save": "محفوظ کریں",
  "Cancel": "منسوخ",
  "Email alerts on": "ای میل اطلاعات فعال",
  "Email alerts off": "ای میل اطلاعات بند",
  "Turn email off": "ای میل بند کریں",
  "Turn email on": "ای میل فعال کریں",
  "This search is already saved.": "یہ تلاش پہلے ہی محفوظ ہے۔",
  "Choose at least one search filter.": "کم از کم ایک تلاش فلٹر منتخب کریں۔",
  "You can save up to 25 searches.": "آپ زیادہ سے زیادہ 25 تلاشیں محفوظ کر سکتے ہیں۔",
  "Install App": "ایپ انسٹال کریں",
  "Welcome back": "واپسی پر خوش آمدید",
  "Login to your Wapas Mila account.": "اپنے واپس ملا اکاؤنٹ میں لاگ اِن کریں۔",
  "Continue with Google": "گوگل کے ساتھ جاری رکھیں",
  "or login with email": "یا ای میل سے لاگ اِن کریں",
  "Email Address": "ای میل ایڈریس",
  "Password": "پاس ورڈ",
  "Forgot password?": "پاس ورڈ بھول گئے؟",
  "New here?": "یہاں نئے ہیں؟",
  "Admin sign-in": "ایڈمن لاگ اِن",
  "Authorized administrator account only": "صرف مجاز ایڈمن اکاؤنٹ",
  "Send reset link": "ری سیٹ لنک بھیجیں",
  "Loading your account...": "آپ کا اکاؤنٹ لوڈ ہو رہا ہے...",
  "Account status:": "اکاؤنٹ کی حالت:",
  "Please verify your email.": "اپنی ای میل کی تصدیق کریں۔",
  "Open the link we emailed you (check Spam too).": "ہماری بھیجی ہوئی ای میل کا لنک کھولیں (اسپیم بھی دیکھیں)۔",
  "Resend email": "ای میل دوبارہ بھیجیں",
  "I verified - refresh": "تصدیق ہو گئی - تازہ کریں",
  "Email status": "ای میل کی حالت",
  "Member since": "رکنیت شروع ہوئی",
  "Member area": "رکن کا صفحہ",
  "You are approved. Use the secure Lost & Found and Heroes features.": "آپ منظور شدہ ہیں۔ محفوظ گمشدہ اور ہیرو فیچرز استعمال کریں۔",
  "Private Chat": "نجی چیٹ",
  "Hero Wall": "ہیرو وال",
  "Verified returns": "تصدیق شدہ واپسی",
  "Monthly Hero stars": "ماہانہ ہیرو ستارے",
  "Enable browser push alerts": "براؤزر پش اطلاعات فعال کریں",
  "Disable browser push alerts": "براؤزر پش اطلاعات بند کریں",
  "Your conversations": "آپ کی گفتگو",
  "Sign in to load your conversations.": "گفتگو دیکھنے کے لیے لاگ اِن کریں۔",
  "Conversation": "گفتگو",
  "Never share phone numbers, emails or external messaging links.": "فون نمبر، ای میل یا بیرونی میسجنگ لنک کبھی شیئر نہ کریں۔",
  "Appeal account restriction": "اکاؤنٹ پابندی کے خلاف اپیل",
  "Write a safe message": "محفوظ پیغام لکھیں",
  "Message": "پیغام",
  "Send": "بھیجیں",
  "Attach PDF or image": "PDF یا تصویر منسلک کریں",
  "Browse Lost & Found": "گمشدہ اور ملی ہوئی اشیاء دیکھیں",
  "How to use Wapas Mila": "واپس ملا کیسے استعمال کریں",
  "Create your account": "اپنا اکاؤنٹ بنائیں",
  "Sign up with email or Google, verify your email and select an available city.": "ای میل یا گوگل سے اکاؤنٹ بنائیں، ای میل کی تصدیق کریں اور دستیاب شہر منتخب کریں۔",
  "Choose Lost or Found": "گمشدہ یا ملی ہوئی چیز منتخب کریں",
  "Post clear, honest details about an item you lost or one you found.": "گمشدہ یا ملی ہوئی چیز کی واضح اور درست تفصیل لکھیں۔",
  "Wait for approval": "منظوری کا انتظار کریں",
  "Public posts are reviewed before they appear in the community list.": "عوامی پوسٹس کمیونٹی میں دکھانے سے پہلے جانچی جاتی ہیں۔",
  "Search safely": "محفوظ طریقے سے تلاش کریں",
  "Filter posts by type, category, date and location, then open the matching item.": "پوسٹس کو قسم، زمرے، تاریخ اور مقام کے لحاظ سے فلٹر کریں، پھر متعلقہ چیز کھولیں۔",
  "Start private chat": "نجی چیٹ شروع کریں",
  "Use the in-app chat to discuss ownership clues without sharing public contact details.": "عوامی رابطہ معلومات کے بغیر ملکیت کے اشاروں پر بات کرنے کے لیے ایپ چیٹ استعمال کریں۔",
  "Confirm the return": "واپسی کی تصدیق کریں",
  "Meet safely, verify ownership and confirm the return through the approved process.": "محفوظ طریقے سے ملیں، ملکیت کی تصدیق کریں اور منظور شدہ طریقے سے واپسی کی تصدیق کریں۔",
  "Main features": "اہم خصوصیات",
  "Account approval": "اکاؤنٹ کی منظوری",
  "Verified accounts and controlled account status help keep the community accountable.": "تصدیق شدہ اکاؤنٹس اور اکاؤنٹ کی نگرانی کمیونٹی کو ذمہ دار رکھتی ہے۔",
  "Lost & Found posts": "گمشدہ اور ملی ہوئی پوسٹس",
  "Add item type, category, description, approximate location, date and photos.": "چیز کی قسم، زمرہ، تفصیل، تقریبی مقام، تاریخ اور تصاویر شامل کریں۔",
  "Safe private chat": "محفوظ نجی چیٹ",
  "Discuss a post privately; attachments and reports are handled with moderation controls.": "پوسٹ پر نجی گفتگو کریں؛ منسلک فائلوں اور رپورٹس کی نگرانی ہوتی ہے۔",
  "Public search": "عوامی تلاش",
  "Search approved posts and filter by lost/found type, category or date.": "منظور شدہ پوسٹس تلاش کریں اور قسم، زمرے یا تاریخ سے فلٹر کریں۔",
  "Installable PWA": "انسٹال ہونے والی ویب ایپ",
  "Use Wapas Mila as an app from supported browsers on desktop or mobile.": "موبائل یا کمپیوٹر کے معاون براؤزر میں واپس ملا کو ایپ کے طور پر استعمال کریں۔",
  "Community rules — 20 simple points": "کمیونٹی کے اصول — 20 آسان نکات",
  "Give only true and accurate item information.": "صرف سچی اور درست معلومات دیں۔",
  "Post one clear item once; avoid duplicate listings.": "ہر چیز کی ایک واضح پوسٹ کریں؛ نقل سے گریز کریں۔",
  "Never publish another person’s private information.": "کسی دوسرے شخص کی نجی معلومات شائع نہ کریں۔",
  "Do not add phone numbers or emails to public posts.": "عوامی پوسٹس میں فون نمبر یا ای میل نہ دیں۔",
  "Do not share WhatsApp, Telegram or other external links.": "واٹس ایپ، ٹیلیگرام یا دوسرے بیرونی لنکس شیئر نہ کریں۔",
  "Do not request advance fees, deposits or gift cards.": "پیشگی فیس، ضمانتی رقم یا گفٹ کارڈ نہ مانگیں۔",
  "Keep exact addresses private until ownership is verified.": "ملکیت کی تصدیق تک اصل پتے نجی رکھیں۔",
  "Use only approximate areas or safe landmarks publicly.": "عوامی طور پر صرف تقریبی علاقے یا محفوظ مشہور مقامات بتائیں۔",
  "Upload only clear photos you are allowed to share.": "صرف واضح اور اجازت یافتہ تصاویر اپ لوڈ کریں۔",
  "Do not upload documents with visible private details.": "نجی معلومات والے دستاویزات اپ لوڈ نہ کریں۔",
  "Respect the Admin decision and correction requests.": "ایڈمن کے فیصلے اور اصلاح کی درخواستوں کا احترام کریں۔",
  "Report scams, abuse or suspicious posts immediately.": "دھوکہ دہی، بدسلوکی یا مشکوک پوسٹس کی فوراً رپورٹ کریں۔",
  "Never threaten, harass or insult another member.": "کسی رکن کو دھمکی، ہراساں یا توہین نہ کریں۔",
  "Do not claim an item unless you can verify it.": "کسی چیز کا دعویٰ تبھی کریں جب تصدیق کر سکیں۔",
  "Ask about clues privately instead of revealing them publicly.": "اشارے عوامی کرنے کے بجائے نجی طور پر پوچھیں۔",
  "Choose a safe, public place for valuable-item meetings.": "قیمتی چیز کے لیے محفوظ عوامی جگہ پر ملیں۔",
  "Bring no outsider or payment arrangement to a handover.": "حوالگی میں غیر متعلقہ شخص یا ادائیگی کا انتظام شامل نہ کریں۔",
  "Confirm a return only after the rightful owner receives it.": "واپسی کی تصدیق صرف اصل مالک کو چیز ملنے کے بعد کریں۔",
  "Remove misleading or completed posts when required.": "ضرورت پڑنے پر گمراہ کن یا مکمل پوسٹس ہٹا دیں۔",
  "Use Wapas Mila responsibly, respectfully and honestly.": "واپس ملا کو ذمہ داری، احترام اور دیانت داری سے استعمال کریں۔",
  "Safety reminder:": "حفاظتی یاد دہانی:",
  "About Wapas Mila - Safe Lost & Found Community": "واپس ملا کے بارے میں - محفوظ گمشدہ و ملی ہوئی اشیاء کی کمیونٹی",
  "Search city": "شہر تلاش کریں",
  "Search name / email / mobile": "نام / ای میل / موبائل تلاش کریں",
  "Add country name": "ملک کا نام شامل کریں",
  "New registrations open": "نئی رجسٹریشن کھلی ہے",
  "Maintenance mode": "مرمت کا موڈ",
  "Country availability": "ملک کی دستیابی",
  "Save settings": "ترتیبات محفوظ کریں",
  "Admin Activity Log": "ایڈمن سرگرمیوں کا ریکارڈ",
  "Private chat review": "نجی چیٹ کا جائزہ",
  "Close": "بند کریں",
  "City name": "شہر کا نام",
  "Country": "ملک",
  "Edit public post": "عوامی پوسٹ میں ترمیم",
  "Save changes": "تبدیلیاں محفوظ کریں",
  "Smart Assistant": "اسمارٹ اسسٹنٹ",
  "Ask AI Assistant": "اسمارٹ اسسٹنٹ سے مدد لیں",
  "Ask Smart Assistant": "اسمارٹ اسسٹنٹ استعمال کریں",
  "Free Smart Assistant": "مفت اسمارٹ اسسٹنٹ",
  "FREE SMART ASSISTANT · NO API NEEDED": "مفت اسمارٹ اسسٹنٹ · بغیر API",
  "Instant Post Drafts & Live Match Check": "فوری پوسٹ ڈرافٹ اور لائیو میچ چیک",
  "Analyze & Draft Post →": "تجزیہ کریں اور ڈرافٹ بنائیں ←",
  "Auto-detect": "خودکار شناخت",
  "I Lost Item": "میری چیز گم ہوئی",
  "I Found Item": "مجھے چیز ملی",
  "Approved account": "منظور شدہ اکاؤنٹ",
  "Report Lost Item": "گمشدہ چیز کی پوسٹ",
  "Report Found Item": "ملی ہوئی چیز کی پوسٹ",
  "Explore Items": "اشیاء دیکھیں",
  "Find Lost Items": "گمشدہ اشیاء تلاش کریں",
  "Report Found Items": "ملی ہوئی اشیاء رپورٹ کریں",
  "My Posts": "میری پوسٹس",
  "Messages": "پیغامات",
  "Rewards & Achievements": "انعامات اور کامیابیاں",
  "Returned Items History": "واپس کی گئی اشیاء",
  "My Profile": "میری پروفائل",
  "Help & Support": "مدد اور سپورٹ",
  "Operations Overview": "آپریشنز کا جائزہ",
  "Administrator Dashboard": "ایڈمنسٹریٹر ڈیش بورڈ",
  "Review Pending": "زیرِ التوا دیکھیں",
  "Moderate Items": "اشیاء کی نگرانی",
  "Contact Inbox": "رابطہ ان باکس",
  "Export CSV": "CSV برآمد کریں",
  "Refresh Data": "ڈیٹا تازہ کریں",
  "Daily Operations": "روزانہ آپریشنز",
  "Today's Operations Brief": "آج کا آپریشنز خلاصہ",
  "Daily Priority Action Plan": "روزانہ ترجیحی ایکشن پلان",
  "7-Day Daily Activity Trend": "7 دن کی سرگرمی کا رجحان",
  "Platform Overview": "پلیٹ فارم کے مجموعی اعداد و شمار",
  "Pending Approvals": "زیرِ التوا منظوریاں",
  "Review Requests": "نظرِ ثانی درخواستیں",
  "Lost Items": "گمشدہ اشیاء",
  "Found Items": "ملی ہوئی اشیاء",
  "Returned Items": "واپس کی گئی اشیاء",
  "Messages & Moderation": "پیغامات اور نگرانی",
  "Reports": "رپورٹس",
  "Rewards Management": "انعامات کا انتظام",
  "Cities & Universities": "شہر اور یونیورسٹیاں",
  "Contact Messages": "رابطہ پیغامات",
  "Email Management": "ای میل انتظام",
  "Audit Logs": "آڈٹ لاگز",
  "Website Management": "ویب سائٹ انتظام",
  "Admin Settings": "ایڈمن ترتیبات",
  "My Admin Account": "میرا ایڈمن اکاؤنٹ",
  "All Platform Posts": "پورے پلیٹ فارم کی تمام پوسٹس",
  "Live feed of approved Lost & Found posts from across Pakistan": "پاکستان بھر سے منظور شدہ گمشدہ اور ملی ہوئی پوسٹس کی لائیو فیڈ",
  "Refresh Feed": "فیڈ تازہ کریں",
  "Full Explore": "مکمل تلاش",
  "All Posts": "تمام پوسٹس",
  "Search all platform posts...": "پورے پلیٹ فارم کی پوسٹس تلاش کریں...",
  "Show More Posts": "مزید پوسٹس دیکھیں",
  "Auto-Approve Controls": "خودکار منظوری کے کنٹرولز",
  "Switch instant approval ON or OFF anytime for users and Lost & Found posts.": "صارفین اور گمشدہ/ملی ہوئی پوسٹس کے لیے فوری منظوری کسی بھی وقت آن یا آف کریں۔",
  "Auto-approve new user registrations": "نئے صارفین کے اکاؤنٹس خودکار منظور کریں",
  "Auto-approve new Lost & Found posts": "نئی گمشدہ اور ملی ہوئی پوسٹس خودکار منظور کریں",
  "Save website settings": "ویب سائٹ کی ترتیبات محفوظ کریں",
  "Post published live across Wapas Mila!": "پوسٹ پورے واپس ملا پر لائیو شائع ہو گئی ہے!",
  "Workspace": "ورک اسپیس",
  "Settings": "ترتیبات",
  "Settings & More": "ترتیبات اور مزید",
  "Profile & Preferences": "پروفائل اور ترتیبات",
  "Returned History": "واپسی کی تاریخ",
  "Rewards & Heroes": "انعامات اور ہیروز",
  "All Website Posts": "ویب سائٹ کی تمام پوسٹس",
  "Workspace Home": "ورک اسپیس ہوم",
  "Saved Search Alerts": "محفوظ تلاش اطلاعات",
  "Photo, verification & live location": "تصویر، تصدیق اور لائیو مقام",
  "Match updates & chat alerts": "میچ اپ ڈیٹس اور چیٹ اطلاعات",
  "Verified return archive & certificates": "تصدیق شدہ واپسی اور سرٹیفکیٹس",
  "Share feedback & website ideas": "رائے اور ویب سائٹ تجاویز دیں",
  "Email & browser match rules": "ای میل اور براؤزر میچ اصول",
  "Contact Admin, WhatsApp & FAQs": "ایڈمن رابطہ، واٹس ایپ اور سوالات",
  "English": "English",
  "اردو": "اردو"
}));
const reverseTranslations = new Map([...translations].map(([english, urdu]) => [urdu, english]));

function isIgnoredElement(element) {
  return Boolean(element?.closest?.("[data-i18n-ignore]"));
}

function translateNode(node, language) {
  if (isIgnoredElement(node?.parentElement)) return;
  const raw = node.nodeValue;
  const trimmed = raw.trim();
  if (!trimmed) return;
  const english = reverseTranslations.get(trimmed) || trimmed;
  const translated = language === "ur" ? translations.get(english) : english;
  if (translated && translated !== trimmed) node.nodeValue = raw.replace(trimmed, translated);
}

function translateAttributes(element, language) {
  if (!element || isIgnoredElement(element)) return;
  for (const attribute of ["placeholder", "aria-label", "title"]) {
    const value = element.getAttribute(attribute);
    if (!value) continue;
    const english = reverseTranslations.get(value) || value;
    const translated = language === "ur" ? translations.get(english) : english;
    if (translated && translated !== value) element.setAttribute(attribute, translated);
  }
}

function applyLanguage(language) {
  const selected = language === "ur" ? "ur" : "en";
  document.documentElement.lang = selected;
  document.documentElement.dir = selected === "ur" ? "rtl" : "ltr";
  const englishTitle = reverseTranslations.get(document.title) || document.title;
  document.title = selected === "ur" ? translations.get(englishTitle) || englishTitle : englishTitle;
  document.querySelectorAll("body *").forEach(element => {
    translateAttributes(element, selected);
    element.childNodes.forEach(child => {
      if (child.nodeType === Node.TEXT_NODE) translateNode(child, selected);
    });
  });
  localStorage.setItem("wapas-mila-language", selected);
  const button = document.querySelector("[data-language-toggle]");
  if (button) {
    button.textContent = selected === "ur" ? "English" : "اردو";
    button.setAttribute("aria-label", selected === "ur" ? "Switch to English" : "اردو میں دیکھیں");
  }
}

const languageButton = document.createElement("button");
languageButton.type = "button";
languageButton.className = "btn btn-outline btn-sm language-toggle";
languageButton.dataset.languageToggle = "";
languageButton.addEventListener("click", () => {
  applyLanguage(document.documentElement.lang === "ur" ? "en" : "ur");
});

const header = document.querySelector(".nav");
const wsTopRight = document.querySelector(".ws-top-right");
const pendingTopbar = document.querySelector(".pending-topbar");
const adminTopRight = document.querySelector(".admin-topbar-right");

if (header) {
  header.insertBefore(languageButton, header.querySelector("#navLinks") || null);
} else if (wsTopRight) {
  languageButton.className = "wbtn ghost small language-toggle ws-lang-toggle";
  wsTopRight.insertBefore(languageButton, wsTopRight.firstChild);
} else if (pendingTopbar) {
  languageButton.className = "btn btn-outline btn-sm language-toggle pending-lang-toggle";
  const logoutBtn = pendingTopbar.querySelector("#topLogoutBtn");
  pendingTopbar.insertBefore(languageButton, logoutBtn || null);
} else if (adminTopRight) {
  languageButton.className = "btn btn-outline btn-sm language-toggle admin-lang-toggle";
  const reloadBtn = adminTopRight.querySelector("#overviewReload");
  adminTopRight.insertBefore(languageButton, reloadBtn || adminTopRight.firstChild);
} else {
  languageButton.classList.add("language-toggle-fixed");
  document.body.append(languageButton);
}

const language = localStorage.getItem("wapas-mila-language") || "en";
applyLanguage(language);
new MutationObserver(records => {
  const selected = document.documentElement.lang;
  for (const record of records) {
    if (record.type === "characterData") translateNode(record.target, selected);
    else if (record.type === "attributes") translateAttributes(record.target, selected);
    record.addedNodes?.forEach(node => {
      if (node.nodeType === Node.TEXT_NODE) translateNode(node, selected);
      else if (node.nodeType === Node.ELEMENT_NODE && !isIgnoredElement(node)) {
        translateAttributes(node, selected);
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          translateAttributes(walker.currentNode.parentElement, selected);
          translateNode(walker.currentNode, selected);
        }
      }
    });
  }
}).observe(document.body, {
  subtree: true, childList: true, characterData: true, attributes: true,
  attributeFilter: ["placeholder", "aria-label", "title"]
});
