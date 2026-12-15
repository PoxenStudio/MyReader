import { md5 } from 'js-md5';
import WebSocket from 'isomorphic-ws';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { randomMd5, stubTranslation as _ } from '@/utils/misc';
import { LRUCache } from '@/utils/lru';
import { genSSML } from '@/utils/ssml';
import { fetchWithAuth } from '@/utils/fetch';
import { getAPIBaseUrl, isTauriAppPlatform } from '@/services/environment';

// Cloudflare Workers expose a global `WebSocketPair` that is not available in
// browsers or Node.js. The Node `ws` package (used transitively via
// `isomorphic-ws`) cannot run on Workers because it relies on
// `http.createConnection`, which the Workers runtime does not implement.
// Detecting Workers lets us use the fetch-based WebSocket upgrade pattern
// (`fetch(..., { headers: { Upgrade: 'websocket' } })`) instead.
const isCloudflareWorkers = () =>
  typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair !== 'undefined';

// The WebSocket returned by a Cloudflare Workers upgrade response must be
// `accept()`ed before use. This minimal interface captures the bits we need
// without pulling in `@cloudflare/workers-types`.
interface AcceptableWebSocket {
  accept(): void;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
}

type UpgradeResponse = Response & { webSocket?: AcceptableWebSocket };

const EDGE_SPEECH_URL = 'wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1';
const EDGE_API_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM_FULL_VERSION = '143.0.3650.75';
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0];
const SEC_MS_GEC_VERSION = `1-${CHROMIUM_FULL_VERSION}`;

const EDGE_TTS_VOICES = {
  'af-ZA': ['af-ZA-AdriNeural', 'af-ZA-WillemNeural'],
  'am-ET': ['am-ET-AmehaNeural', 'am-ET-MekdesNeural'],
  'ar-AE': ['ar-AE-FatimaNeural', 'ar-AE-HamdanNeural'],
  'ar-BH': ['ar-BH-AliNeural', 'ar-BH-LailaNeural'],
  'ar-DZ': ['ar-DZ-AminaNeural', 'ar-DZ-IsmaelNeural'],
  'ar-EG': ['ar-EG-SalmaNeural', 'ar-EG-ShakirNeural'],
  'ar-IQ': ['ar-IQ-BasselNeural', 'ar-IQ-RanaNeural'],
  'ar-JO': ['ar-JO-SanaNeural', 'ar-JO-TaimNeural'],
  'ar-KW': ['ar-KW-FahedNeural', 'ar-KW-NouraNeural'],
  'ar-LB': ['ar-LB-LaylaNeural', 'ar-LB-RamiNeural'],
  'ar-LY': ['ar-LY-ImanNeural', 'ar-LY-OmarNeural'],
  'ar-MA': ['ar-MA-JamalNeural', 'ar-MA-MounaNeural'],
  'ar-OM': ['ar-OM-AbdullahNeural', 'ar-OM-AyshaNeural'],
  'ar-QA': ['ar-QA-AmalNeural', 'ar-QA-MoazNeural'],
  'ar-SA': ['ar-SA-HamedNeural', 'ar-SA-ZariyahNeural'],
  'ar-SY': ['ar-SY-AmanyNeural', 'ar-SY-LaithNeural'],
  'ar-TN': ['ar-TN-HediNeural', 'ar-TN-ReemNeural'],
  'ar-YE': ['ar-YE-MaryamNeural', 'ar-YE-SalehNeural'],
  'az-AZ': ['az-AZ-BabekNeural', 'az-AZ-BanuNeural'],
  'bg-BG': ['bg-BG-BorislavNeural', 'bg-BG-KalinaNeural'],
  'bn-BD': ['bn-BD-NabanitaNeural', 'bn-BD-PradeepNeural'],
  'bn-IN': ['bn-IN-BashkarNeural', 'bn-IN-TanishaaNeural'],
  'bs-BA': ['bs-BA-GoranNeural', 'bs-BA-VesnaNeural'],
  'ca-ES': ['ca-ES-EnricNeural', 'ca-ES-JoanaNeural'],
  'cs-CZ': ['cs-CZ-AntoninNeural', 'cs-CZ-VlastaNeural'],
  'cy-GB': ['cy-GB-AledNeural', 'cy-GB-NiaNeural'],
  'da-DK': ['da-DK-ChristelNeural', 'da-DK-JeppeNeural'],
  'de-AT': ['de-AT-IngridNeural', 'de-AT-JonasNeural'],
  'de-CH': ['de-CH-JanNeural', 'de-CH-LeniNeural'],
  'de-DE': [
    'de-DE-AmalaNeural',
    'de-DE-ConradNeural',
    'de-DE-FlorianMultilingualNeural',
    'de-DE-KatjaNeural',
    'de-DE-KillianNeural',
    'de-DE-SeraphinaMultilingualNeural',
  ],
  'el-GR': ['el-GR-AthinaNeural', 'el-GR-NestorasNeural'],
  'en-AU': ['en-AU-NatashaNeural', 'en-AU-WilliamNeural'],
  'en-CA': ['en-CA-ClaraNeural', 'en-CA-LiamNeural'],
  'en-GB': [
    'en-GB-LibbyNeural',
    'en-GB-MaisieNeural',
    'en-GB-RyanNeural',
    'en-GB-SoniaNeural',
    'en-GB-ThomasNeural',
  ],
  'en-HK': ['en-HK-SamNeural', 'en-HK-YanNeural'],
  'en-IE': ['en-IE-ConnorNeural', 'en-IE-EmilyNeural'],
  'en-IN': ['en-IN-NeerjaExpressiveNeural', 'en-IN-NeerjaNeural', 'en-IN-PrabhatNeural'],
  'en-KE': ['en-KE-AsiliaNeural', 'en-KE-ChilembaNeural'],
  'en-NG': ['en-NG-AbeoNeural', 'en-NG-EzinneNeural'],
  'en-NZ': ['en-NZ-MitchellNeural', 'en-NZ-MollyNeural'],
  'en-PH': ['en-PH-JamesNeural', 'en-PH-RosaNeural'],
  'en-SG': ['en-SG-LunaNeural', 'en-SG-WayneNeural'],
  'en-TZ': ['en-TZ-ElimuNeural', 'en-TZ-ImaniNeural'],
  'en-US': [
    'en-US-AnaNeural',
    'en-US-AndrewMultilingualNeural',
    'en-US-AndrewNeural',
    'en-US-AriaNeural',
    'en-US-AvaMultilingualNeural',
    'en-US-AvaNeural',
    'en-US-BrianMultilingualNeural',
    'en-US-BrianNeural',
    'en-US-ChristopherNeural',
    'en-US-EmmaMultilingualNeural',
    'en-US-EmmaNeural',
    'en-US-EricNeural',
    'en-US-GuyNeural',
    'en-US-JennyNeural',
    'en-US-MichelleNeural',
    'en-US-RogerNeural',
    'en-US-SteffanNeural',
  ],
  'es-AR': ['es-AR-ElenaNeural', 'es-AR-TomasNeural'],
  'es-BO': ['es-BO-MarceloNeural', 'es-BO-SofiaNeural'],
  'es-CL': ['es-CL-CatalinaNeural', 'es-CL-LorenzoNeural'],
  'es-CO': ['es-CO-GonzaloNeural', 'es-CO-SalomeNeural'],
  'es-CR': ['es-CR-JuanNeural', 'es-CR-MariaNeural'],
  'es-CU': ['es-CU-BelkysNeural', 'es-CU-ManuelNeural'],
  'es-DO': ['es-DO-EmilioNeural', 'es-DO-RamonaNeural'],
  'es-EC': ['es-EC-AndreaNeural', 'es-EC-LuisNeural'],
  'es-ES': ['es-ES-AlvaroNeural', 'es-ES-ElviraNeural', 'es-ES-XimenaNeural'],
  'es-US': ['es-US-AlonsoNeural', 'es-US-PalomaNeural'],
  'et-EE': ['et-EE-AnuNeural', 'et-EE-KertNeural'],
  'fa-IR': ['fa-IR-DilaraNeural', 'fa-IR-FaridNeural'],
  'fi-FI': ['fi-FI-HarriNeural', 'fi-FI-NooraNeural'],
  'fil-PH': ['fil-PH-AngeloNeural', 'fil-PH-BlessicaNeural'],
  'fr-BE': ['fr-BE-CharlineNeural', 'fr-BE-GerardNeural'],
  'fr-CA': ['fr-CA-AntoineNeural', 'fr-CA-JeanNeural', 'fr-CA-SylvieNeural', 'fr-CA-ThierryNeural'],
  'fr-CH': ['fr-CH-ArianeNeural', 'fr-CH-FabriceNeural'],
  'fr-FR': [
    'fr-FR-DeniseNeural',
    'fr-FR-EloiseNeural',
    'fr-FR-HenriNeural',
    'fr-FR-RemyMultilingualNeural',
    'fr-FR-VivienneMultilingualNeural',
  ],
  'ga-IE': ['ga-IE-ColmNeural', 'ga-IE-OrlaNeural'],
  'gl-ES': ['gl-ES-RoiNeural', 'gl-ES-SabelaNeural'],
  'gu-IN': ['gu-IN-DhwaniNeural', 'gu-IN-NiranjanNeural'],
  'he-IL': ['he-IL-AvriNeural', 'he-IL-HilaNeural'],
  'hi-IN': ['hi-IN-MadhurNeural', 'hi-IN-SwaraNeural'],
  'hr-HR': ['hr-HR-GabrijelaNeural', 'hr-HR-SreckoNeural'],
  'hu-HU': ['hu-HU-NoemiNeural', 'hu-HU-TamasNeural'],
  'id-ID': ['id-ID-ArdiNeural', 'id-ID-GadisNeural'],
  'is-IS': ['is-IS-GudrunNeural', 'is-IS-GunnarNeural'],
  'it-IT': [
    'it-IT-DiegoNeural',
    'it-IT-ElsaNeural',
    'it-IT-GiuseppeMultilingualNeural',
    'it-IT-IsabellaNeural',
  ],
  'iu-Cans-CA': ['iu-Cans-CA-SiqiniqNeural', 'iu-Cans-CA-TaqqiqNeural'],
  'iu-Latn-CA': ['iu-Latn-CA-SiqiniqNeural', 'iu-Latn-CA-TaqqiqNeural'],
  'ja-JP': ['ja-JP-KeitaNeural', 'ja-JP-NanamiNeural'],
  'jv-ID': ['jv-ID-DimasNeural', 'jv-ID-SitiNeural'],
  'ka-GE': ['ka-GE-EkaNeural', 'ka-GE-GiorgiNeural'],
  'kk-KZ': ['kk-KZ-AigulNeural', 'kk-KZ-DauletNeural'],
  'km-KH': ['km-KH-PisethNeural', 'km-KH-SreymomNeural'],
  'kn-IN': ['kn-IN-GaganNeural', 'kn-IN-SapnaNeural'],
  'ko-KR': ['ko-KR-HyunsuMultilingualNeural', 'ko-KR-InJoonNeural', 'ko-KR-SunHiNeural'],
  'lo-LA': ['lo-LA-ChanthavongNeural', 'lo-LA-KeomanyNeural'],
  'lt-LT': ['lt-LT-LeonasNeural', 'lt-LT-OnaNeural'],
  'lv-LV': ['lv-LV-EveritaNeural', 'lv-LV-NilsNeural'],
  'mk-MK': ['mk-MK-AleksandarNeural', 'mk-MK-MarijaNeural'],
  'ml-IN': ['ml-IN-MidhunNeural', 'ml-IN-SobhanaNeural'],
  'mn-MN': ['mn-MN-BataaNeural', 'mn-MN-YesuiNeural'],
  'mr-IN': ['mr-IN-AarohiNeural', 'mr-IN-ManoharNeural'],
  'ms-MY': ['ms-MY-OsmanNeural', 'ms-MY-YasminNeural'],
  'mt-MT': ['mt-MT-GraceNeural', 'mt-MT-JosephNeural'],
  'my-MM': ['my-MM-NilarNeural', 'my-MM-ThihaNeural'],
  'nb-NO': ['nb-NO-FinnNeural', 'nb-NO-PernilleNeural'],
  'ne-NP': ['ne-NP-HemkalaNeural', 'ne-NP-SagarNeural'],
  'nl-BE': ['nl-BE-ArnaudNeural', 'nl-BE-DenaNeural'],
  'nl-NL': ['nl-NL-ColetteNeural', 'nl-NL-FennaNeural', 'nl-NL-MaartenNeural'],
  'pl-PL': ['pl-PL-MarekNeural', 'pl-PL-ZofiaNeural'],
  'ps-AF': ['ps-AF-GulNawazNeural', 'ps-AF-LatifaNeural'],
  'pt-BR': ['pt-BR-AntonioNeural', 'pt-BR-FranciscaNeural', 'pt-BR-ThalitaMultilingualNeural'],
  'pt-PT': ['pt-PT-DuarteNeural', 'pt-PT-RaquelNeural'],
  'ro-RO': ['ro-RO-AlinaNeural', 'ro-RO-EmilNeural'],
  'ru-RU': ['ru-RU-DmitryNeural', 'ru-RU-SvetlanaNeural'],
  'si-LK': ['si-LK-SameeraNeural', 'si-LK-ThiliniNeural'],
  'sk-SK': ['sk-SK-LukasNeural', 'sk-SK-ViktoriaNeural'],
  'sl-SI': ['sl-SI-PetraNeural', 'sl-SI-RokNeural'],
  'so-SO': ['so-SO-MuuseNeural', 'so-SO-UbaxNeural'],
  'sq-AL': ['sq-AL-AnilaNeural', 'sq-AL-IlirNeural'],
  'sr-RS': ['sr-RS-NicholasNeural', 'sr-RS-SophieNeural'],
  'su-ID': ['su-ID-JajangNeural', 'su-ID-TutiNeural'],
  'sv-SE': ['sv-SE-MattiasNeural', 'sv-SE-SofieNeural'],
  'sw-KE': ['sw-KE-RafikiNeural', 'sw-KE-ZuriNeural'],
  'sw-TZ': ['sw-TZ-DaudiNeural', 'sw-TZ-RehemaNeural'],
  'ta-IN': ['ta-IN-PallaviNeural', 'ta-IN-ValluvarNeural'],
  'ta-LK': ['ta-LK-KumarNeural', 'ta-LK-SaranyaNeural'],
  'ta-MY': ['ta-MY-KaniNeural', 'ta-MY-SuryaNeural'],
  'ta-SG': ['ta-SG-AnbuNeural', 'ta-SG-VenbaNeural'],
  'te-IN': ['te-IN-MohanNeural', 'te-IN-ShrutiNeural'],
  'th-TH': ['th-TH-NiwatNeural', 'th-TH-PremwadeeNeural'],
  'tr-TR': ['tr-TR-AhmetNeural', 'tr-TR-EmelNeural'],
  'uk-UA': ['uk-UA-OstapNeural', 'uk-UA-PolinaNeural'],
  'ur-IN': ['ur-IN-GulNeural', 'ur-IN-SalmanNeural'],
  'ur-PK': ['ur-PK-AsadNeural', 'ur-PK-UzmaNeural'],
  'uz-UZ': ['uz-UZ-MadinaNeural', 'uz-UZ-SardorNeural'],
  'vi-VN': ['vi-VN-HoaiMyNeural', 'vi-VN-NamMinhNeural'],
  'zh-CN': [
    'zh-CN-XiaoxiaoNeural',
    'zh-CN-XiaoyiNeural',
    'zh-CN-YunjianNeural',
    'zh-CN-YunxiNeural',
    'zh-CN-YunxiaNeural',
    'zh-CN-YunyangNeural',
    'zh-CN-liaoning-XiaobeiNeural',
    'zh-CN-shaanxi-XiaoniNeural',
  ],
  'zh-HK': ['zh-HK-HiuGaaiNeural', 'zh-HK-HiuMaanNeural', 'zh-HK-WanLungNeural'],
  'zh-TW': ['zh-TW-HsiaoChenNeural', 'zh-TW-HsiaoYuNeural', 'zh-TW-YunJheNeural'],
  'zu-ZA': ['zu-ZA-ThandoNeural', 'zu-ZA-ThembaNeural'],
};

const WIN_EPOCH_OFFSET = 11644473600;
const S_TO_NS = 1_000_000_000;

const generateSecMsGec = async () => {
  let ticks = Math.floor(Date.now() / 1000);
  ticks += WIN_EPOCH_OFFSET;
  ticks -= ticks % 300;
  ticks *= S_TO_NS / 100;
  const strToHash = `${ticks.toFixed(0)}${EDGE_API_TOKEN}`;
  const encoder = new TextEncoder();
  const data = encoder.encode(strToHash);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
};

const generateMuid = () => {
  // Generate 16 random bytes (32 hex characters)
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);

  return Array.from(array)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
};

const genVoiceList = (voices: Record<string, string[]>) => {
  return Object.entries(voices).flatMap(([lang, voices]) => {
    return voices.map((id) => {
      const name = id.replace(`${lang}-`, '').replace('Neural', '');
      return { name, id, lang };
    });
  });
};

// Voice persona names (e.g. "Xiaoxiao", "Yunxi") are shown to users via
// `_(voice.name)` in TTSPlayerSheet, but the names themselves are computed at
// runtime from EDGE_TTS_VOICES ids, so the i18next scanner can't discover
// them by walking genVoiceList(). Every literal name is declared here so
// `pnpm i18n:extract` emits a translatable key for each one (see
// docs/i18n.md). Keep this list in sync with EDGE_TTS_VOICES — the
// `EDGE_TTS_VOICE_NAME_KEYS` unit test fails if a name goes unregistered.
export const EDGE_TTS_VOICE_NAME_KEYS = [
  _('Aarohi'),
  _('Abdullah'),
  _('Abeo'),
  _('Adri'),
  _('Ahmet'),
  _('Aigul'),
  _('Aled'),
  _('Aleksandar'),
  _('Ali'),
  _('Alina'),
  _('Alonso'),
  _('Alvaro'),
  _('Amal'),
  _('Amala'),
  _('Amany'),
  _('Ameha'),
  _('Amina'),
  _('Ana'),
  _('Anbu'),
  _('Andrea'),
  _('Andrew'),
  _('AndrewMultilingual'),
  _('Angelo'),
  _('Anila'),
  _('Antoine'),
  _('Antonin'),
  _('Antonio'),
  _('Anu'),
  _('Ardi'),
  _('Aria'),
  _('Ariane'),
  _('Arnaud'),
  _('Asad'),
  _('Asilia'),
  _('Athina'),
  _('Ava'),
  _('AvaMultilingual'),
  _('Avri'),
  _('Aysha'),
  _('Babek'),
  _('Banu'),
  _('Bashkar'),
  _('Bassel'),
  _('Bataa'),
  _('Belkys'),
  _('Blessica'),
  _('Borislav'),
  _('Brian'),
  _('BrianMultilingual'),
  _('Catalina'),
  _('Chanthavong'),
  _('Charline'),
  _('Chilemba'),
  _('Christel'),
  _('Christopher'),
  _('Clara'),
  _('Colette'),
  _('Colm'),
  _('Connor'),
  _('Conrad'),
  _('Daudi'),
  _('Daulet'),
  _('Dena'),
  _('Denise'),
  _('Dhwani'),
  _('Diego'),
  _('Dilara'),
  _('Dimas'),
  _('Dmitry'),
  _('Duarte'),
  _('Eka'),
  _('Elena'),
  _('Elimu'),
  _('Eloise'),
  _('Elsa'),
  _('Elvira'),
  _('Emel'),
  _('Emil'),
  _('Emilio'),
  _('Emily'),
  _('Emma'),
  _('EmmaMultilingual'),
  _('Enric'),
  _('Eric'),
  _('Everita'),
  _('Ezinne'),
  _('Fabrice'),
  _('Fahed'),
  _('Farid'),
  _('Fatima'),
  _('Fenna'),
  _('Finn'),
  _('FlorianMultilingual'),
  _('Francisca'),
  _('Gabrijela'),
  _('Gadis'),
  _('Gagan'),
  _('Gerard'),
  _('Giorgi'),
  _('GiuseppeMultilingual'),
  _('Gonzalo'),
  _('Goran'),
  _('Grace'),
  _('Gudrun'),
  _('Gul'),
  _('GulNawaz'),
  _('Gunnar'),
  _('Guy'),
  _('Hamdan'),
  _('Hamed'),
  _('Harri'),
  _('Hedi'),
  _('Hemkala'),
  _('Henri'),
  _('Hila'),
  _('HiuGaai'),
  _('HiuMaan'),
  _('HoaiMy'),
  _('HsiaoChen'),
  _('HsiaoYu'),
  _('HyunsuMultilingual'),
  _('Ilir'),
  _('Iman'),
  _('Imani'),
  _('InJoon'),
  _('Ingrid'),
  _('Isabella'),
  _('Ismael'),
  _('Jajang'),
  _('Jamal'),
  _('James'),
  _('Jan'),
  _('Jean'),
  _('Jenny'),
  _('Jeppe'),
  _('Joana'),
  _('Jonas'),
  _('Joseph'),
  _('Juan'),
  _('Kalina'),
  _('Kani'),
  _('Katja'),
  _('Keita'),
  _('Keomany'),
  _('Kert'),
  _('Killian'),
  _('Kumar'),
  _('Laila'),
  _('Laith'),
  _('Latifa'),
  _('Layla'),
  _('Leni'),
  _('Leonas'),
  _('Liam'),
  _('Libby'),
  _('Lorenzo'),
  _('Luis'),
  _('Lukas'),
  _('Luna'),
  _('Maarten'),
  _('Madhur'),
  _('Madina'),
  _('Maisie'),
  _('Manohar'),
  _('Manuel'),
  _('Marcelo'),
  _('Marek'),
  _('Maria'),
  _('Marija'),
  _('Maryam'),
  _('Mattias'),
  _('Mekdes'),
  _('Michelle'),
  _('Midhun'),
  _('Mitchell'),
  _('Moaz'),
  _('Mohan'),
  _('Molly'),
  _('Mouna'),
  _('Muuse'),
  _('Nabanita'),
  _('NamMinh'),
  _('Nanami'),
  _('Natasha'),
  _('Neerja'),
  _('NeerjaExpressive'),
  _('Nestoras'),
  _('Nia'),
  _('Nicholas'),
  _('Nilar'),
  _('Nils'),
  _('Niranjan'),
  _('Niwat'),
  _('Noemi'),
  _('Noora'),
  _('Noura'),
  _('Omar'),
  _('Ona'),
  _('Orla'),
  _('Osman'),
  _('Ostap'),
  _('Pallavi'),
  _('Paloma'),
  _('Pernille'),
  _('Petra'),
  _('Piseth'),
  _('Polina'),
  _('Prabhat'),
  _('Pradeep'),
  _('Premwadee'),
  _('Rafiki'),
  _('Rami'),
  _('Ramona'),
  _('Rana'),
  _('Raquel'),
  _('Reem'),
  _('Rehema'),
  _('RemyMultilingual'),
  _('Roger'),
  _('Roi'),
  _('Rok'),
  _('Rosa'),
  _('Ryan'),
  _('Sabela'),
  _('Sagar'),
  _('Saleh'),
  _('Salma'),
  _('Salman'),
  _('Salome'),
  _('Sam'),
  _('Sameera'),
  _('Sana'),
  _('Sapna'),
  _('Saranya'),
  _('Sardor'),
  _('SeraphinaMultilingual'),
  _('Shakir'),
  _('Shruti'),
  _('Siqiniq'),
  _('Siti'),
  _('Sobhana'),
  _('Sofia'),
  _('Sofie'),
  _('Sonia'),
  _('Sophie'),
  _('Srecko'),
  _('Sreymom'),
  _('Steffan'),
  _('SunHi'),
  _('Surya'),
  _('Svetlana'),
  _('Swara'),
  _('Sylvie'),
  _('Taim'),
  _('Tamas'),
  _('Tanishaa'),
  _('Taqqiq'),
  _('ThalitaMultilingual'),
  _('Thando'),
  _('Themba'),
  _('Thierry'),
  _('Thiha'),
  _('Thilini'),
  _('Thomas'),
  _('Tomas'),
  _('Tuti'),
  _('Ubax'),
  _('Uzma'),
  _('Valluvar'),
  _('Venba'),
  _('Vesna'),
  _('Viktoria'),
  _('VivienneMultilingual'),
  _('Vlasta'),
  _('WanLung'),
  _('Wayne'),
  _('Willem'),
  _('William'),
  _('Xiaoxiao'),
  _('Xiaoyi'),
  _('Ximena'),
  _('Yan'),
  _('Yasmin'),
  _('Yesui'),
  _('YunJhe'),
  _('Yunjian'),
  _('Yunxi'),
  _('Yunxia'),
  _('Yunyang'),
  _('Zariyah'),
  _('Zofia'),
  _('Zuri'),
  _('liaoning-Xiaobei'),
  _('shaanxi-Xiaoni'),
] as const;

export interface EdgeTTSPayload {
  lang: string;
  text: string;
  voice: string;
  rate: number;
  pitch: number;
}

// A word boundary reported by the Edge TTS service via `audio.metadata`
// frames. Offsets and durations are in 100-nanosecond ticks relative to the
// start of the audio stream; `text` is the verbatim span of the input text.
export interface TTSWordBoundary {
  offset: number;
  duration: number;
  text: string;
}

interface AudioMetadataEntry {
  Type?: string;
  Data?: {
    Offset?: number;
    Duration?: number;
    text?: { Text?: string };
  };
}

export const parseAudioMetadataBody = (body: string): TTSWordBoundary[] => {
  try {
    const parsed = JSON.parse(body) as { Metadata?: AudioMetadataEntry[] };
    const boundaries: TTSWordBoundary[] = [];
    for (const entry of parsed.Metadata ?? []) {
      if (entry.Type !== 'WordBoundary') continue;
      const offset = entry.Data?.Offset;
      const text = entry.Data?.text?.Text;
      if (typeof offset !== 'number' || typeof text !== 'string' || !text) continue;
      boundaries.push({ offset, duration: entry.Data?.Duration ?? 0, text });
    }
    return boundaries;
  } catch {
    return [];
  }
};

export interface EdgeSpeechAudio {
  response: Response;
  boundaries: TTSWordBoundary[];
}

// Response header used to carry word boundaries through the authenticated
// HTTPS proxy route (`/api/tts/edge`), which streams only the audio body.
export const WORD_BOUNDARIES_HEADER = 'X-TTS-Word-Boundaries';

// HTTP header values must be ASCII, but boundary `text` can be any script
// (em-dashes, CJK, accents). Percent-encode the JSON so the header stays
// ASCII-safe across Node, browsers, and Cloudflare Workers.
export const serializeWordBoundaries = (boundaries: TTSWordBoundary[]): string =>
  encodeURIComponent(JSON.stringify(boundaries));

export const parseWordBoundariesHeader = (value: string | null): TTSWordBoundary[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(decodeURIComponent(value));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (b: unknown): b is TTSWordBoundary =>
        !!b &&
        typeof (b as TTSWordBoundary).offset === 'number' &&
        typeof (b as TTSWordBoundary).duration === 'number' &&
        typeof (b as TTSWordBoundary).text === 'string',
    );
  } catch {
    return [];
  }
};

export const hashTTSPayload = (payload: EdgeTTSPayload): string => {
  const base = JSON.stringify(payload);
  return md5(base);
};

export type EDGE_TTS_PROTOCOL = 'wss' | 'https';

export class EdgeSpeechTTS {
  static voices = genVoiceList(EDGE_TTS_VOICES);
  private static audioCache = new LRUCache<string, Blob>(200);
  private static boundariesCache = new LRUCache<string, TTSWordBoundary[]>(200);
  // In-flight fetches keyed by payload hash. The LRU dedupes storage, not
  // requests: the playback scheduler and the preload paths race for the same
  // sentences at every paragraph start, and without this map each racer opens
  // its own WSS connection for the same audio.
  private static inflight = new Map<
    string,
    Promise<{ blob: Blob; boundaries: TTSWordBoundary[] }>
  >();
  private protocol: EDGE_TTS_PROTOCOL = 'wss';

  constructor(protocol?: EDGE_TTS_PROTOCOL) {
    if (protocol) {
      this.protocol = protocol;
    }
  }

  async #fetchEdgeSpeechHttp(
    { lang, text, voice, rate }: EdgeTTSPayload,
    signal?: AbortSignal,
  ): Promise<Response> {
    const body = JSON.stringify({ input: text, voice, rate, lang });

    // Prefer the connected MyBooks server's own `/api/tts/edge` proxy (see
    // document/MyReader_Embedded_WebApp.md §14.3) over MyReader's own route:
    // it's the same server-side-proxy trick (real headers, no browser
    // Origin/CORS limits), and keeps TTS on whichever backend the user is
    // actually using instead of a separate, unrelated one.
    const host = typeof window !== 'undefined' ? localStorage.getItem('mybooks_host') : null;

    let response: Response;
    if (host && isTauriAppPlatform()) {
      const normalizedHost = host.endsWith('/') ? host.slice(0, -1) : host;
      response = await (tauriFetch as unknown as typeof fetch)(`${normalizedHost}/api/tts/edge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal,
      });
    } else if (host) {
      // Web: route through the same-origin Next.js proxy so the browser's
      // MyBooks cookie is forwarded server-to-server (avoids CORS/cross-site
      // cookie issues), same pattern as `fetchMyBooks` in mybooksService.ts.
      const url = `/api/mybooks/proxy/tts/edge?host=${encodeURIComponent(host)}`;
      response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal,
      });
    } else {
      // No MyBooks connection: fall back to MyReader's own `/api/tts/edge`.
      const url = getAPIBaseUrl() + '/tts/edge';
      response = await fetchWithAuth(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal,
      });
    }

    if (!response.ok) {
      throw new Error(`Edge TTS HTTP request failed: ${response.status} ${response.statusText}`);
    }

    return response;
  }

  async #fetchEdgeSpeechWs(
    { lang, text, voice, rate }: EdgeTTSPayload,
    signal?: AbortSignal,
  ): Promise<EdgeSpeechAudio> {
    if (signal?.aborted) throw new Error('Aborted');
    const connectId = randomMd5();
    const params = new URLSearchParams({
      'Ocp-Apim-Subscription-Key': EDGE_API_TOKEN,
      ConnectionId: connectId,
      'Sec-MS-GEC': await generateSecMsGec(),
      'Sec-MS-GEC-Version': SEC_MS_GEC_VERSION,
    });
    const url = `${EDGE_SPEECH_URL}?${params.toString()}`;
    console.log('[EdgeTTS] WebSocket URL:', url);
    const date = new Date().toString();
    const baseHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' +
        ` (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36` +
        ` Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`,
      'Accept-Encoding': 'gzip, deflate, br, zstd',
      'Accept-Language': 'en-US,en;q=0.9',
      Pragma: 'no-cache',
      'Cache-Control': 'no-cache',
      Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
      'Sec-WebSocket-Version': '13',
      Cookie: `muid=${generateMuid()};`,
    };
    const configHeaders = {
      'Content-Type': 'application/json; charset=utf-8',
      Path: 'speech.config',
      'X-Timestamp': date,
    };
    const contentHeaders = {
      'Content-Type': 'application/ssml+xml',
      Path: 'ssml',
      'X-RequestId': connectId,
      'X-Timestamp': date,
    };
    const configContent = JSON.stringify({
      context: {
        synthesis: {
          audio: {
            metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: true },
            outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
          },
        },
      },
    });

    const genSendContent = (headerObj: Record<string, string>, content: string) => {
      let header = '';
      for (const key of Object.keys(headerObj)) {
        header += `${key}: ${headerObj[key]}\r\n`;
      }
      return `${header}\r\n${content}`;
    };

    const getHeadersAndData = (message: string) => {
      const lines = message.split('\n');
      const headers: Record<string, string> = {};
      let body = '';
      let lineIdx = 0;

      for (lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const line = lines[lineIdx]!.trim();
        if (!line) break;
        const separatorIndex = line.indexOf(':');
        if (separatorIndex === -1) continue;
        const key = line.slice(0, separatorIndex).trim();
        const value = line.slice(separatorIndex + 1).trim();
        headers[key] = value;
      }

      for (lineIdx = lineIdx + 1; lineIdx < lines.length; lineIdx++) {
        body += lines[lineIdx] + '\n';
      }

      return { headers, body };
    };

    const ssml = genSSML(lang, text, voice, rate);
    const content = genSendContent(contentHeaders, ssml);
    const config = genSendContent(configHeaders, configContent);

    if (isTauriAppPlatform()) {
      return new Promise((resolve, reject) => {
        let settled = false;
        let socket: { disconnect: () => Promise<void> } | null = null;
        let messageUnlisten: (() => void) | null = null;
        const closeSocket = () => {
          try {
            const result = socket?.disconnect();
            if (result) void result.catch(() => {});
          } catch {
            // ignore close failures
          }
        };
        const cleanup = () => {
          signal?.removeEventListener('abort', onAbort);
          messageUnlisten?.();
          messageUnlisten = null;
        };
        const onAbort = () => fail(new Error('Aborted'));
        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          closeSocket();
          reject(err);
        };
        const finish = (audio: EdgeSpeechAudio) => {
          if (settled) return;
          settled = true;
          cleanup();
          closeSocket();
          resolve(audio);
        };
        if (signal?.aborted) {
          fail(new Error('Aborted'));
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });

        (async () => {
          try {
            const TauriWebSocket = (await import('@tauri-apps/plugin-websocket')).default;
            const ws = await TauriWebSocket.connect(url, { headers: baseHeaders });
            if (settled) {
              await ws.disconnect().catch(() => {});
              return;
            }
            socket = ws;
            let audioData = new ArrayBuffer(0);
            const boundaries: TTSWordBoundary[] = [];
            messageUnlisten = ws.addListener((msg) => {
              if (settled) return;
              if (msg.type === 'Text') {
                const { headers, body } = getHeadersAndData(msg.data as string);
                if (headers['Path'] === 'audio.metadata') {
                  boundaries.push(...parseAudioMetadataBody(body.trim()));
                } else if (headers['Path'] === 'turn.end') {
                  if (!audioData.byteLength) {
                    fail(new Error('No audio data received.'));
                    return;
                  }
                  finish({ response: new Response(audioData), boundaries });
                }
              } else if (msg.type === 'Binary') {
                let buffer: ArrayBufferLike;
                if (msg.data instanceof Uint8Array) {
                  buffer = msg.data.buffer;
                } else {
                  buffer = new Uint8Array(msg.data).buffer;
                }
                const dataView = new DataView(buffer);
                const headerLength = dataView.getInt16(0);
                if (buffer.byteLength > headerLength + 2) {
                  const newBody = buffer.slice(2 + headerLength);
                  const merged = new Uint8Array(audioData.byteLength + newBody.byteLength);
                  merged.set(new Uint8Array(audioData), 0);
                  merged.set(new Uint8Array(newBody), audioData.byteLength);
                  audioData = merged.buffer;
                }
              } else if (msg.type === 'Close') {
                fail(new Error('WebSocket closed before turn.end'));
              }
            });
            if (settled) return;
            await ws.send(config);
            await ws.send(content);
          } catch (error) {
            fail(error instanceof Error ? error : new Error(`WebSocket error occurred: ${error}`));
          }
        })();
      });
    } else if (isCloudflareWorkers()) {
      // The Workers path backs the HTTPS proxy route. It captures both the
      // audio body and the word boundaries (audio.metadata frames) so the
      // route can forward boundaries via the WORD_BOUNDARIES_HEADER.
      return new Promise<EdgeSpeechAudio>((resolve, reject) => {
        (async () => {
          try {
            // Cloudflare Workers cannot use the `ws` npm package because it
            // relies on `http.createConnection`. Instead, WebSockets are
            // opened by calling `fetch()` with an `Upgrade: websocket`
            // header. The response has status 101 and a `webSocket`
            // property that must be `accept()`ed before sending data.
            const upgradeUrl = url.replace(/^wss:\/\//i, 'https://');
            const upgradeResponse = (await fetch(upgradeUrl, {
              headers: {
                ...baseHeaders,
                Upgrade: 'websocket',
              },
              signal,
            })) as UpgradeResponse;

            if (upgradeResponse.status !== 101 || !upgradeResponse.webSocket) {
              return reject(
                new Error(`WebSocket upgrade failed with status ${upgradeResponse.status}`),
              );
            }

            const ws = upgradeResponse.webSocket;
            let audioData = new ArrayBuffer(0);
            const boundaries: TTSWordBoundary[] = [];
            let settled = false;
            const cleanupAbort = () => signal?.removeEventListener('abort', onAbort);
            const onAbort = () => {
              if (settled) return;
              settled = true;
              cleanupAbort();
              try {
                ws.close();
              } catch {
                // ignore close failures
              }
              reject(new Error('Aborted'));
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener('abort', onAbort, { once: true });
            // Cloudflare Workers deliver binary WebSocket frames as `Blob`,
            // whose conversion to bytes (`blob.arrayBuffer()`) is async.
            // Chain every binary message through this promise so frames are
            // appended in receive order and `turn.end` (or `close`) can
            // await the tail before finalizing the audio payload.
            let pendingBinary: Promise<void> = Promise.resolve();

            const appendBinary = (buffer: ArrayBufferLike) => {
              const dataView = new DataView(buffer);
              const headerLength = dataView.getInt16(0);
              if (buffer.byteLength > headerLength + 2) {
                const newBody = new Uint8Array(buffer).slice(2 + headerLength);
                const merged = new Uint8Array(audioData.byteLength + newBody.byteLength);
                merged.set(new Uint8Array(audioData), 0);
                merged.set(newBody, audioData.byteLength);
                audioData = merged.buffer;
              }
            };

            const enqueueBinary = (getBuffer: () => Promise<ArrayBufferLike> | ArrayBufferLike) => {
              pendingBinary = pendingBinary.then(async () => {
                if (settled) return;
                const buffer = await getBuffer();
                if (settled) return;
                appendBinary(buffer);
              });
            };

            const finalize = () => {
              if (settled) return;
              settled = true;
              cleanupAbort();
              if (!audioData.byteLength) {
                reject(new Error('No audio data received.'));
              } else {
                resolve({ response: new Response(audioData), boundaries });
              }
            };

            const onMessage = (event: { data: unknown }) => {
              if (settled) return;
              const data = event.data;
              if (typeof data === 'string') {
                const { headers, body } = getHeadersAndData(data);
                if (headers['Path'] === 'audio.metadata') {
                  boundaries.push(...parseAudioMetadataBody(body.trim()));
                  return;
                }
                if (headers['Path'] === 'turn.end') {
                  // Wait for any in-flight Blob decodes to complete before
                  // deciding whether audio was received.
                  pendingBinary
                    .then(() => {
                      try {
                        ws.close();
                      } catch {
                        // ignore close failures
                      }
                      finalize();
                    })
                    .catch(() => {
                      if (settled) return;
                      settled = true;
                      reject(new Error('No audio data received.'));
                    });
                }
                return;
              }
              if (data instanceof ArrayBuffer) {
                enqueueBinary(() => data);
                return;
              }
              if (data instanceof Uint8Array) {
                enqueueBinary(() =>
                  data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
                );
                return;
              }
              if (typeof Blob !== 'undefined' && data instanceof Blob) {
                // Cloudflare Workers path: convert Blob -> ArrayBuffer asynchronously.
                enqueueBinary(() => (data as Blob).arrayBuffer());
                return;
              }
            };

            ws.addEventListener('message', onMessage);
            ws.addEventListener('close', () => {
              if (settled) return;
              // Drain any pending Blob decodes that may still be in-flight.
              pendingBinary
                .then(() => finalize())
                .catch(() => {
                  if (settled) return;
                  settled = true;
                  reject(new Error('No audio data received.'));
                });
            });
            ws.addEventListener('error', () => {
              if (settled) return;
              settled = true;
              cleanupAbort();
              reject(new Error('WebSocket error occurred.'));
            });

            ws.accept();
            ws.send(config);
            ws.send(content);
          } catch (error) {
            reject(
              new Error(
                `WebSocket error occurred: ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
          }
        })();
      });
    } else {
      return new Promise((resolve, reject) => {
        // In browsers isomorphic-ws is the native WebSocket, whose second
        // argument is a subprotocol list — passing an options object throws
        // SyntaxError. Custom headers are only supported (and only needed)
        // in Node, where `ws` accepts (url, options).
        const ws =
          typeof window === 'undefined'
            ? new WebSocket(url, { headers: baseHeaders })
            : new WebSocket(url);
        ws.binaryType = 'arraybuffer';

        let audioData = new ArrayBuffer(0);
        const boundaries: TTSWordBoundary[] = [];
        let settled = false;
        const cleanup = () => signal?.removeEventListener('abort', onAbort);
        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            ws.close();
          } catch {
            // ignore close failures
          }
          reject(new Error('Aborted'));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });

        const finish = () => {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            ws.close();
          } catch {
            // ignore close failures
          }
          if (!audioData.byteLength) {
            reject(new Error('No audio data received.'));
          } else {
            resolve({ response: new Response(audioData), boundaries });
          }
        };

        ws.addEventListener('open', () => {
          if (settled) return;
          ws.send(config);
          ws.send(content);
        });

        ws.addEventListener('message', (event: WebSocket.MessageEvent) => {
          if (settled) return;
          if (typeof event.data === 'string') {
            const { headers, body } = getHeadersAndData(event.data);
            if (headers['Path'] === 'audio.metadata') {
              boundaries.push(...parseAudioMetadataBody(body.trim()));
            } else if (headers['Path'] === 'turn.end') {
              finish();
            }
          } else if (event.data instanceof ArrayBuffer) {
            const dataView = new DataView(event.data);
            const headerLength = dataView.getInt16(0);
            if (event.data.byteLength > headerLength + 2) {
              const newBody = event.data.slice(2 + headerLength);
              const merged = new Uint8Array(audioData.byteLength + newBody.byteLength);
              merged.set(new Uint8Array(audioData), 0);
              merged.set(new Uint8Array(newBody), audioData.byteLength);
              audioData = merged.buffer;
            }
          }
        });

        ws.addEventListener('close', () => {
          if (settled) return;
          settled = true;
          cleanup();
          if (!audioData.byteLength) {
            reject(new Error('No audio data received.'));
          } else {
            resolve({ response: new Response(audioData), boundaries });
          }
        });

        ws.addEventListener('error', () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('WebSocket error occurred.'));
        });
      });
    }
  }

  async #fetchEdgeSpeech(payload: EdgeTTSPayload, signal?: AbortSignal): Promise<EdgeSpeechAudio> {
    if (this.protocol === 'https') {
      // The HTTPS proxy streams the audio body and carries word boundaries in
      // the WORD_BOUNDARIES_HEADER response header (see /api/tts/edge route).
      const response = await this.#fetchEdgeSpeechHttp(payload, signal);
      return {
        response,
        boundaries: parseWordBoundariesHeader(response.headers.get(WORD_BOUNDARIES_HEADER)),
      };
    } else {
      return this.#fetchEdgeSpeechWs(payload, signal);
    }
  }

  async create(payload: EdgeTTSPayload, signal?: AbortSignal): Promise<Response> {
    return (await this.#fetchEdgeSpeech(payload, signal)).response;
  }

  // Server-side helper for the /api/tts/edge route: returns the audio Response
  // together with the captured word boundaries so the route can forward them.
  async createWithBoundaries(payload: EdgeTTSPayload): Promise<EdgeSpeechAudio> {
    return this.#fetchEdgeSpeech(payload);
  }

  // Fetch (or reuse) the audio blob + boundaries for a payload, deduplicating
  // both stored results (LRU) and in-flight requests (inflight map).
  async #fetchAndCache(
    payload: EdgeTTSPayload,
  ): Promise<{ blob: Blob; boundaries: TTSWordBoundary[] }> {
    const cacheKey = hashTTSPayload(payload);
    const cachedBlob = EdgeSpeechTTS.audioCache.get(cacheKey);
    if (cachedBlob) {
      return { blob: cachedBlob, boundaries: EdgeSpeechTTS.boundariesCache.get(cacheKey) ?? [] };
    }
    const pending = EdgeSpeechTTS.inflight.get(cacheKey);
    if (pending) return pending;
    const promise = (async () => {
      const { response, boundaries } = await this.#fetchEdgeSpeech(payload);
      const arrayBuffer = await response.arrayBuffer();
      const blob = new Blob([arrayBuffer], { type: 'audio/mpeg' });
      EdgeSpeechTTS.audioCache.set(cacheKey, blob);
      EdgeSpeechTTS.boundariesCache.set(cacheKey, boundaries);
      return { blob, boundaries };
    })();
    EdgeSpeechTTS.inflight.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      EdgeSpeechTTS.inflight.delete(cacheKey);
    }
  }

  // Audio bytes for Web Audio decoding. The cache keeps a Blob and every call
  // mints a fresh ArrayBuffer copy via blob.arrayBuffer() — WebKit's
  // decodeAudioData detaches its input, so handing out a shared buffer would
  // break replay from cache on Safari.
  async createAudioData(
    payload: EdgeTTSPayload,
  ): Promise<{ data: ArrayBuffer; boundaries: TTSWordBoundary[] }> {
    const { blob, boundaries } = await this.#fetchAndCache(payload);
    return { data: await blob.arrayBuffer(), boundaries };
  }
}
