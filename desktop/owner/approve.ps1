$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$node=Join-Path $env:ProgramFiles 'nodejs\node.exe'
$tool=Join-Path $PSScriptRoot 'approve.cjs'
$pick=New-Object Windows.Forms.OpenFileDialog
$pick.Title='درخواست فعال‌سازی آتلیه را انتخاب کنید'
$pick.Filter='HEKMAT (*.hreq)|*.hreq'
if($pick.ShowDialog() -ne 'OK'){return}
try {
  $preview=& $node $tool preview $pick.FileName 2>$null
  if($LASTEXITCODE -ne 0){throw 'invalid'}
  $r=$preview | ConvertFrom-Json
}catch{[void][Windows.Forms.MessageBox]::Show('تأیید هویت ممکن نیست. ثبت اولیهٔ دستگاه مالک و اعتبار یک‌روزهٔ درخواست را بررسی کنید.');return}
$form=New-Object Windows.Forms.Form
$form.Text='حکمت | تأیید مالک'
$form.ClientSize=New-Object Drawing.Size(490,270)
$form.StartPosition='CenterScreen'
$form.RightToLeft='Yes'
$form.Font=New-Object Drawing.Font('Tahoma',11)
$label=New-Object Windows.Forms.Label
$label.SetBounds(18,16,450,132)
$label.Text="فعال‌سازی نسخهٔ ویندوز برای آتلیهٔ زیر`n$($r.label)`n$($r.atelier)`nنام و شناسه را بررسی کنید. اینترنت را قطع کنید و رمز کلید مالک را وارد کنید."
$box=New-Object Windows.Forms.TextBox
$box.SetBounds(18,155,450,32)
$box.UseSystemPasswordChar=$true
$box.RightToLeft='No'
$ok=New-Object Windows.Forms.Button
$ok.SetBounds(18,202,450,46)
$ok.Text='تأیید و ساخت فایل فعال‌سازی'
$ok.DialogResult='OK'
$form.Controls.AddRange(@($label,$box,$ok))
if($form.ShowDialog() -ne 'OK'){$form.Dispose();return}
try{
  foreach($n in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()){
    if($n.OperationalStatus -eq 'Up' -and $n.NetworkInterfaceType -ne 'Loopback'){
      if($n.Name -ne 'vEthernet (Default Switch)' -or $n.Description -notlike 'Hyper-V Virtual Ethernet Adapter*' -or $n.GetIPProperties().GatewayAddresses.Count){throw 'online'}
    }
  }
  $bytes=[Text.Encoding]::UTF8.GetBytes($box.Text)
  $box.Clear()
  $out=[Convert]::ToBase64String($bytes) | & $node $tool approve $pick.FileName $r.hash 2>$null
  if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $out)){throw 'failed'}
  [void][Windows.Forms.MessageBox]::Show('فایل تأیید آماده است. پس از اتصال، در مدیریت مرکزی روی «ثبت فایل تأیید» بزنید و همین فایل را انتخاب کنید.')
  Start-Process -FilePath "$env:SystemRoot\explorer.exe" -ArgumentList ('/select,"'+$out+'"')
}catch{[void][Windows.Forms.MessageBox]::Show('صدور انجام نشد. قطع اینترنت، رمز، اعتبار درخواست و سابقهٔ تأیید را بررسی کنید.')}
finally{if($bytes){[Array]::Clear($bytes,0,$bytes.Length)};$form.Dispose()}
