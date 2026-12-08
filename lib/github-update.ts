import { APP_VERSION } from "@/lib/app-version";
import { compareVersionStrings, normalizeVersion } from "@/lib/version-compare";
import { readResponseJsonBounded, ResponseBodyLimitExceededError } from "@/lib/app-request";
import { ClientRequestCancelledError, UpstreamTimeoutError, withUpstreamDeadline } from "@/lib/upstream-control";
import resourceBudgets from "@/shared/resource-budgets.json";

export type DesktopUpdateState = {
  phase: "idle" | "checking" | "latest" | "available" | "downloading" | "downloaded" | "installing" | "error";
  currentVersion: string;
  latestVersion?: string;
  percent?: number;
  error?: "network" | "timeout" | "metadata" | "integrity" | "unsupported" | "save" | "installError";
};

export const updateUiCopy = {
  zh: { download: "下载并更新", cancel: "取消下载", install: "重试安装", downloading: "正在下载更新 {percent}%", downloaded: "下载已校验，正在保存并准备安装…", installing: "正在安装更新…", network: "无法连接更新服务，请检查网络或系统代理后重试。", timeout: "更新请求超时，请重试。", metadata: "新版的更新文件尚未就绪，请稍后重试或打开下载页。", integrity: "安装包校验失败，未安装。请重新下载。", unsupported: "请在已安装的 Windows x64 桌面版中更新。", save: "草稿或设置未能保存，尚未安装。请处理保存错误后重试。", installError: "无法启动安装，请重试或打开下载页。" },
  "zh-TW": { download: "下載並更新", cancel: "取消下載", install: "重試安裝", downloading: "正在下載更新 {percent}%", downloaded: "下載已驗證，正在儲存並準備安裝…", installing: "正在安裝更新…", network: "無法連線至更新服務，請檢查網路或系統代理後重試。", timeout: "更新請求逾時，請重試。", metadata: "新版更新檔案尚未就緒，請稍後重試或開啟下載頁。", integrity: "安裝程式驗證失敗，尚未安裝。請重新下載。", unsupported: "請在已安裝的 Windows x64 桌面版中更新。", save: "草稿或設定未能儲存，尚未安裝。請處理儲存錯誤後重試。", installError: "無法啟動安裝，請重試或開啟下載頁。" },
  en: { download: "Download and update", cancel: "Cancel download", install: "Retry installation", downloading: "Downloading update {percent}%", downloaded: "Download verified. Saving and preparing to install…", installing: "Installing update…", network: "Cannot reach the update service. Check your network or system proxy and retry.", timeout: "The update request timed out. Please retry.", metadata: "Update files are not ready. Retry later or open the download page.", integrity: "Installer verification failed. Nothing was installed. Please download again.", unsupported: "Update from the installed Windows x64 desktop app.", save: "Your draft or settings could not be saved. Resolve the save error and retry installation.", installError: "Cannot start the installer. Retry or open the download page." },
  fr: { download: "Télécharger et mettre à jour", cancel: "Annuler le téléchargement", install: "Réessayer l’installation", downloading: "Téléchargement de la mise à jour : {percent} %", downloaded: "Téléchargement vérifié. Enregistrement avant installation…", installing: "Installation de la mise à jour…", network: "Service de mise à jour inaccessible. Vérifiez le réseau ou le proxy système et réessayez.", timeout: "La demande de mise à jour a expiré. Réessayez.", metadata: "Les fichiers ne sont pas prêts. Réessayez plus tard ou ouvrez la page de téléchargement.", integrity: "Échec de la vérification. Aucune installation effectuée. Téléchargez à nouveau.", unsupported: "Effectuez la mise à jour depuis l’application Windows x64 installée.", save: "Impossible d’enregistrer le brouillon ou les paramètres. Corrigez l’erreur avant de réessayer.", installError: "Impossible de lancer l’installation. Réessayez ou ouvrez la page de téléchargement." },
  ja: { download: "ダウンロードして更新", cancel: "ダウンロードを中止", install: "インストールを再試行", downloading: "更新をダウンロード中 {percent}%", downloaded: "検証が完了しました。保存してインストールを準備中…", installing: "更新をインストール中…", network: "更新サービスに接続できません。ネットワークまたはシステムプロキシを確認して再試行してください。", timeout: "更新リクエストがタイムアウトしました。再試行してください。", metadata: "更新ファイルの準備ができていません。後で再試行するか、ダウンロードページを開いてください。", integrity: "検証に失敗したため、インストールしていません。再ダウンロードしてください。", unsupported: "インストール済みの Windows x64 デスクトップ版から更新してください。", save: "下書きまたは設定を保存できませんでした。保存エラーを解決して再試行してください。", installError: "インストールを開始できません。再試行するか、ダウンロードページを開いてください。" },
  es: { download: "Descargar y actualizar", cancel: "Cancelar descarga", install: "Reintentar instalación", downloading: "Descargando actualización: {percent}%", downloaded: "Descarga verificada. Guardando antes de instalar…", installing: "Instalando actualización…", network: "No se puede conectar al servicio. Comprueba la red o el proxy del sistema y reinténtalo.", timeout: "La solicitud agotó el tiempo de espera. Reinténtalo.", metadata: "Los archivos aún no están listos. Reinténtalo más tarde o abre la página de descarga.", integrity: "La verificación falló. No se instaló nada. Vuelve a descargar el archivo.", unsupported: "Actualiza desde la aplicación Windows x64 instalada.", save: "No se pudieron guardar el borrador o los ajustes. Resuelve el error y reintenta la instalación.", installError: "No se puede iniciar la instalación. Reinténtalo o abre la página de descarga." }
} as const;

export function getUpdateLink(result: UpdateResult) {
  if (result.status === "latest" || result.status === "update-available") {
    return result.releaseUrl;
  }

  return "";
}

const LATEST_RELEASE_URL = "https://api.github.com/repos/Qrzzzz/lyrics-card-generator/releases/latest";

export type ReleaseAsset = {
  name: string;
  browser_download_url: string;
};

export type GitHubRelease = {
  tag_name: string;
  html_url: string;
  assets?: ReleaseAsset[];
};

export type UpdateErrorCode =
  | "no_release"
  | "http_error"
  | "network_error"
  | "invalid_release_version"
  | "cancelled"
  | "timeout"
  | "response_too_large";

export type UpdateResult =
  | {
      status: "latest";
      currentVersion: string;
      latestVersion: string;
      releaseUrl: string;
    }
  | {
      status: "update-available";
      currentVersion: string;
      latestVersion: string;
      releaseUrl: string;
      installerUrl?: string;
    }
  | {
      status: "no-release";
      code: "no_release";
      currentVersion: string;
      message: string;
      details?: string;
    }
  | {
      status: "error";
      code: Exclude<UpdateErrorCode, "no_release">;
      currentVersion: string;
      message: string;
      details?: string;
    };

export async function checkGitHubUpdate(
  currentVersion = APP_VERSION,
  clientSignal?: AbortSignal
): Promise<UpdateResult> {
  try {
    return await withUpstreamDeadline(
      clientSignal,
      resourceBudgets.upstreamTimeoutMs.github,
      async (signal) => {
        const response = await fetch(LATEST_RELEASE_URL, {
          headers: {
            accept: "application/vnd.github+json",
            "user-agent": `LyricsCardGenerator/${currentVersion} (https://github.com/Qrzzzz/lyrics-card-generator)`
          },
          signal
        });

        if (response.status === 404) {
          return {
            status: "no-release",
            code: "no_release",
            currentVersion,
            message: "No GitHub Release was found for this project."
          };
        }

        if (!response.ok) {
          return {
            status: "error",
            code: "http_error",
            currentVersion,
            message: `GitHub Releases returned HTTP ${response.status}.`,
            details: response.statusText
          };
        }

        const release = await readResponseJsonBounded<GitHubRelease>(
          response,
          resourceBudgets.upstreamResponseBytes.githubRelease,
          signal
        );
        return buildUpdateResult(release, currentVersion);
      }
    );
  } catch (error) {
    const code = error instanceof ClientRequestCancelledError
      ? "cancelled"
      : error instanceof UpstreamTimeoutError
        ? "timeout"
        : error instanceof ResponseBodyLimitExceededError
          ? "response_too_large"
          : "network_error";
    return {
      status: "error",
      code,
      currentVersion,
      message: code === "timeout"
        ? "GitHub Releases timed out."
        : code === "response_too_large"
          ? "GitHub Releases returned too much data."
          : code === "cancelled"
            ? "The update check was cancelled."
            : "Unable to check GitHub Releases.",
      details: error instanceof Error ? error.message : String(error)
    };
  }
}

export function buildUpdateResult(release: GitHubRelease, currentVersion = APP_VERSION): UpdateResult {
  const latestVersion = normalizeVersion(release.tag_name);
  const comparison = compareVersionStrings(latestVersion, currentVersion);

  if (comparison === null) {
    return {
      status: "error",
      code: "invalid_release_version",
      currentVersion,
      message: "The release version could not be compared.",
      details: `current=${currentVersion}, latest=${release.tag_name}`
    };
  }

  if (comparison <= 0) {
    return {
      status: "latest",
      currentVersion,
      latestVersion,
      releaseUrl: release.html_url
    };
  }

  const assets = release.assets ?? [];

  return {
    status: "update-available",
    currentVersion,
    latestVersion,
    releaseUrl: release.html_url,
    installerUrl: findInstallerUrl(assets)
  };
}

export function findInstallerUrl(assets: ReleaseAsset[]) {
  // Asset selection is intentionally name-based because GitHub Releases does
  // not expose a semantic installer role.
  return assets.find((asset) => {
    const name = asset.name.toLowerCase();
    return name.includes("setup") && /\.(exe|msi)$/i.test(asset.name);
  })?.browser_download_url;
}
