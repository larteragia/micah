# TUI de tela cheia que anota cada SIGWINCH e redesenha com a largura nova.
# O arquivo de log e a prova: se voltar para a aba nao gerar linha nenhuma, o
# programa nunca soube que a coluna mudou e continua desenhando na largura velha.
import os, signal, sys, time

LOG = sys.argv[1]

def anota(evento):
    try:
        c = os.get_terminal_size().columns
    except OSError:
        c = -1
    with open(LOG, "a") as f:
        f.write(f"{time.strftime('%H:%M:%S')} {evento} cols={c}\n")
    return c

def desenha(*_):
    c = anota("sigwinch")
    if c > 0:
        sys.stdout.write("\x1b[H\x1b[2J" + ("#" * c + "\r\n") * 6)
        sys.stdout.flush()

signal.signal(signal.SIGWINCH, desenha)
sys.stdout.write("\x1b[?1049h")
anota("inicio")
desenha()
try:
    time.sleep(300)
finally:
    sys.stdout.write("\x1b[?1049l")
    sys.stdout.flush()
