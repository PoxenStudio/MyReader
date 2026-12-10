"""Apply the local fixes that `app/src-tauri/gen/ohos` loses whenever it is regenerated.

Run after `cargo tauri ohos init` AND after the first `ohos build` (which is what
downloads `@ohos-rs/ability` into gen/ohos/oh_modules), then build again:

    python ops/harmony/post-init.py

Idempotent. Patches applied to the ohpm-fetched `@ohos-rs/ability` package:
  - enable DOM storage / database on the ArkWeb component (otherwise
    localStorage is null and the frontend fails to start)
  - hide ArkWeb's own text-selection menu (copy / select all / ...) so a
    long-press only shows the reader's annotation popup; the native selection
    handles stay
  - route the system Back key to the webview's history (otherwise Back exits
    the app instead of returning to the previous page)

Patches applied to the generated entry module:
  - register a `DocumentViewPicker` folder picker with Rust
    (`initOhosPicker`), so `select_directory` works on HarmonyOS — the dialog
    plugin is not compiled for OHOS
"""
import subprocess
import sys
from pathlib import Path

repo = Path(__file__).resolve().parents[2]
gen = repo / "app" / "src-tauri" / "gen" / "ohos"
pkgs = list((gen / "oh_modules" / ".ohpm").glob("@ohos-rs+ability@*/oh_modules/@ohos-rs/ability/src/main/ets"))
if not pkgs:
    sys.exit("@ohos-rs/ability not found under gen/ohos/oh_modules; run `ohos build` once first.")
ets = pkgs[0]


def patch(path: Path, marker: str, old: str, new: str):
    text = path.read_text(encoding="utf-8")
    if marker in text:
        print("already patched:", path.name, marker)
        return
    if old not in text:
        sys.exit(f"anchor not found in {path}: {old!r}")
    path.write_text(text.replace(old, new, 1), encoding="utf-8")
    print("patched:", path.name, marker)


webview = ets / "webview" / "DefaultWebview.ets"
patch(webview, ".domStorageAccess(true)",
      "    .javaScriptAccess(data?.javascriptEnable)\n",
      "    .javaScriptAccess(data?.javascriptEnable)\n    .domStorageAccess(true)\n    .databaseAccess(true)\n")
patch(webview, ".editMenuOptions(",
      "    .domStorageAccess(true)\n",
      "    .domStorageAccess(true)\n"
      "    .editMenuOptions({\n"
      "      onCreateMenu: (menuItems: Array<TextMenuItem>): Array<TextMenuItem> => [],\n"
      "      onMenuItemClick: (menuItem: TextMenuItem, range: TextRange): boolean => false,\n"
      "    })\n")
patch(webview, "goBackInWebview",
      "export interface WebviewStyle {",
      "export const webviewControllers: web_webview.WebviewController[] = [];\n\n"
      "export function goBackInWebview(): boolean {\n"
      "  for (let i = webviewControllers.length - 1; i >= 0; i--) {\n"
      "    const c = webviewControllers[i];\n"
      "    if (c.accessBackward()) {\n      c.backward();\n      return true;\n    }\n  }\n  return false;\n}\n\n"
      "export interface WebviewStyle {")
patch(webview, "webviewControllers.push",
      "      data.controller = new web_webview.WebviewController(data.webTag) as WebviewController;\n    }\n",
      "      data.controller = new web_webview.WebviewController(data.webTag) as WebviewController;\n    }\n"
      "    webviewControllers.push(data.controller as web_webview.WebviewController);\n")

main_page = ets / "components" / "MainPage.ets"
patch(main_page, "goBackInWebview",
      'import { DefaultXComponent } from "./DefaultXComponent";',
      'import { DefaultXComponent } from "./DefaultXComponent";\nimport { goBackInWebview } from "../webview/DefaultWebview";')
patch(main_page, "onBackPress",
      "struct Index {\n",
      "struct Index {\n  onBackPress(): boolean {\n    return goBackInWebview();\n  }\n\n")

# Pickers for `select_directory` / `select_files`: HarmonyOS has no
# tauri-plugin-dialog, so ArkTS hands `DocumentViewPicker` callbacks to Rust
# through the `initOhosPicker` / `initOhosFilePicker` napi exports (see
# tauri-plugin-native-bridge's ohos_picker).
entry_ability = gen / "entry" / "src" / "main" / "ets" / "entryability" / "EntryAbility.ets"
patch(entry_ability, "@kit.CoreFileKit",
      "import { AbilityConstant } from '@kit.AbilityKit';",
      "import { AbilityConstant } from '@kit.AbilityKit';\nimport { fileUri, picker } from '@kit.CoreFileKit';")
patch(entry_ability, "this.registerOhosPickers();",
      "    super.onCreate(want, launchParam);\n",
      "    super.onCreate(want, launchParam);\n    this.registerOhosPickers();\n")
patch(entry_ability, "private registerOhosPickers",
      "export default class EntryAbility extends RustAbility {\n",
      "export default class EntryAbility extends RustAbility {\n"
      "  private registerOhosPickers(): void {\n"
      "    const nativeModule: ESObject = loadNativeModule(`lib${this.moduleName}.so`);\n"
      "    if (typeof nativeModule.initOhosPicker === \"function\") {\n"
      "      nativeModule.initOhosPicker(() => this.pickDirectory());\n"
      "    }\n"
      "    if (typeof nativeModule.initOhosFilePicker === \"function\") {\n"
      "      nativeModule.initOhosFilePicker((suffixes: string[]) => this.pickFiles(suffixes));\n"
      "    }\n"
      "  }\n\n"
      "  private async pickDirectory(): Promise<string | undefined> {\n"
      "    const options = new picker.DocumentSelectOptions();\n"
      "    options.selectMode = picker.DocumentSelectMode.FOLDER;\n"
      "    options.maxSelectNumber = 1;\n\n"
      "    const uris = await new picker.DocumentViewPicker(this.context).select(options);\n"
      "    if (!uris || uris.length === 0) {\n"
      "      return undefined;\n"
      "    }\n"
      "    return new fileUri.FileUri(uris[0]).path;\n"
      "  }\n\n"
      "  private async pickFiles(suffixes: string[]): Promise<string[]> {\n"
      "    const options = new picker.DocumentSelectOptions();\n"
      "    options.selectMode = picker.DocumentSelectMode.FILE;\n"
      "    if (suffixes && suffixes.length > 0) {\n"
      "      options.fileSuffixFilters = suffixes;\n"
      "    }\n\n"
      "    const uris = await new picker.DocumentViewPicker(this.context).select(options);\n"
      "    if (!uris || uris.length === 0) {\n"
      "      return [];\n"
      "    }\n"
      "    return uris.map((uri: string) => new fileUri.FileUri(uri).path);\n"
      "  }\n\n")

subprocess.run([sys.executable, str(Path(__file__).with_name("apply-icons.py"))], check=True)
