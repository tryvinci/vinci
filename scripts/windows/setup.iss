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

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

; An update must not keep files of the old version.
[InstallDelete]
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\studio"
Type: filesandordirs; Name: "{app}\skills"

[Files]
Source: "app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Vinci Studio"; Filename: "{app}\Vinci Studio.exe"
Name: "{autodesktop}\Vinci Studio"; Filename: "{app}\Vinci Studio.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Vinci Studio.exe"; Description: "{cm:LaunchProgram,Vinci Studio}"; Flags: nowait postinstall skipifsilent
; The app started this setup to update itself (Program.Main in VinciStudio.cs), so start the app again.
Filename: "{app}\Vinci Studio.exe"; Flags: nowait skipifnotsilent; Check: Relaunch

; The person's work and keys are in %USERPROFILE%\.vinci: an uninstall keeps them.
[UninstallDelete]
Type: filesandordirs; Name: "{localappdata}\Vinci"

[Code]
function Relaunch: Boolean;
begin
  Result := ExpandConstant('{param:RELAUNCH|0}') = '1';
end;
