# Apaga o monitor (volta com qualquer movimento de mouse/teclado).
Add-Type -Namespace Mon -Name Win -MemberDefinition @'
[DllImport("user32.dll")]
public static extern int SendMessage(int hWnd, int hMsg, int wParam, int lParam);
'@
# WM_SYSCOMMAND (0x0112) / SC_MONITORPOWER (0xF170) / 2 = desligar
[Mon.Win]::SendMessage(0xffff, 0x0112, 0xF170, 2) | Out-Null
