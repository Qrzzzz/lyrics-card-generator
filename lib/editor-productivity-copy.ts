import type { Locale } from "@/lib/types";

const en = {
  exact: "Exact value", reset: "Restore default", invalid: "Enter a value from {min} to {max}, in steps of {step}.",
  automatic: "Calculated automatically. Turn off automatic sizing to edit.",
  uiSize: "Interface text size", sizes: ["Standard", "Larger", "Largest"],
  separatorInsert: "Insert a separator in Lyrics", fetchRequiresSongLink: "Import a song by search or music link first."
};
type Copy = Omit<typeof en, "sizes"> & { sizes: string[] };
export const productivityCopy: Record<Locale, Copy> = {
  en,
  zh: { exact: "精确数值", reset: "恢复默认", invalid: "请输入 {min} 至 {max} 之间的数值，步长为 {step}。", automatic: "由自动尺寸计算，关闭自动尺寸后可编辑。",
    uiSize: "界面字号", sizes: ["标准", "较大", "大"],
    separatorInsert: "前往歌词插入分隔符", fetchRequiresSongLink: "请先通过搜索或音乐链接导入歌曲。" },
  "zh-TW": { exact: "精確數值", reset: "還原預設", invalid: "請輸入 {min} 至 {max} 之間的數值，間距為 {step}。", automatic: "由自動尺寸計算，關閉自動尺寸後可編輯。",
    uiSize: "介面字級", sizes: ["標準", "較大", "大"],
    separatorInsert: "前往歌詞插入分隔符", fetchRequiresSongLink: "請先透過搜尋或音樂連結匯入歌曲。" },
  fr: { exact: "Valeur exacte", reset: "Rétablir la valeur", invalid: "Saisissez une valeur de {min} à {max}, par pas de {step}.", automatic: "Calcul automatique. Désactivez la taille automatique pour modifier.",
    uiSize: "Taille du texte de l’interface", sizes: ["Standard", "Plus grand", "Très grand"],
    separatorInsert: "Insérer un séparateur dans les paroles", fetchRequiresSongLink: "Importez d’abord un titre par recherche ou lien musical." },
  ja: { exact: "正確な値", reset: "既定値に戻す", invalid: "{min} から {max} の値を {step} 刻みで入力してください。", automatic: "自動計算されています。自動サイズをオフにすると編集できます。",
    uiSize: "画面の文字サイズ", sizes: ["標準", "大きめ", "大"],
    separatorInsert: "歌詞で区切りを挿入", fetchRequiresSongLink: "先に検索または音楽リンクから曲を取り込んでください。" },
  es: { exact: "Valor exacto", reset: "Restaurar valor", invalid: "Introduce un valor de {min} a {max}, en pasos de {step}.", automatic: "Se calcula automáticamente. Desactiva el tamaño automático para editar.",
    uiSize: "Tamaño del texto de la interfaz", sizes: ["Estándar", "Mayor", "Máximo"],
    separatorInsert: "Insertar un separador en la letra", fetchRequiresSongLink: "Importa primero una canción por búsqueda o enlace musical." }
};
