; Setup of the Windows app (Inno Setup 6). It installs for the person only, so it needs no administrator.
; scripts/windows/build-app.sh runs it: ISCC /DVersion=X.Y.Z setup.iss
[Setup]
AppId={{6D0C6E0B-6B0F-4C55-9C52-2A8E0F6C7F31}
AppName=Vinci Studio
AppVersion={#Version}
AppVerName=Vinci Studio {#Version} (alpha)
AppPublisher=Vinci
AppPublisherURL=https://github.com/tryvinci/vinci
DefaultDirName={autopf}\Vinci Studio
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.18362
SourceDir=..\..\dist\windows
OutputDir=.
OutputBaseFilename=Vinci-Studio-{#Version}-x64-unsigned-setup
SetupIconFile=..\..\apps\windows\app.ico
UninstallDisplayIcon={app}\Vinci Studio.exe
Compression=lzma2/fast
LZMANumBlockThreads=4
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
AppMutex=VinciStudio
; A Cancel in the middle would leave no app, because [InstallDelete] below runs first.
AllowCancelDuringInstall=no
; The default (append) keeps the rules of the older versions in the uninstall log. Up to 0.5.1, one of them deletes the
; person's Library (see [UninstallDelete]), so each setup starts a new log.
UninstallLogMode=overwrite

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

; An update must not keep files of the old version.
[InstallDelete]
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\studio"
Type: filesandordirs; Name: "{app}\skills"

; An update finds these folders there already. Only with the flag are they in the new uninstall log too.
[Dirs]
Name: "{app}"; Flags: uninsalwaysuninstall
Name: "{app}\bin"; Flags: uninsalwaysuninstall
Name: "{app}\legal"; Flags: uninsalwaysuninstall
Name: "{app}\legal\npm"; Flags: uninsalwaysuninstall

[Files]
Source: "app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Vinci Studio"; Filename: "{app}\Vinci Studio.exe"
Name: "{autodesktop}\Vinci Studio"; Filename: "{app}\Vinci Studio.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Vinci Studio.exe"; Description: "{cm:LaunchProgram,Vinci Studio}"; Flags: nowait postinstall skipifsilent
; The app started this setup to update itself (Program.Main in VinciStudio.cs), so start the app again.
Filename: "{app}\Vinci Studio.exe"; Flags: nowait skipifnotsilent; Check: Relaunch

; An uninstall keeps what the person made: the work and the keys in %USERPROFILE%\.vinci, and the Library and the
; settings in the web view's store, {localappdata}\Vinci\WebView2. Bug fixed (each uninstall since 0.2.0, 2 of 2 in the
; test of 0.5.1, 0 reports, COREPRODUC-997): the rule here named {localappdata}\Vinci, so the Library was gone.
[UninstallDelete]
Type: filesandordirs; Name: "{localappdata}\Vinci\Logs"
; The web view's copies of pictures and videos.
Type: filesandordirs; Name: "{localappdata}\Vinci\WebView2\EBWebView\Default\Cache"
; An update by hand can leave out the desktop icon of the version before it: that one is not in the new log.
Type: files; Name: "{autodesktop}\Vinci Studio.lnk"

[Messages]
ConfirmUninstall=Do you want to remove %1?%n%nYour work, your keys, your Library and your settings stay on this computer.

[Code]
function Relaunch: Boolean;
begin
  Result := ExpandConstant('{param:RELAUNCH|0}') = '1';
end;
