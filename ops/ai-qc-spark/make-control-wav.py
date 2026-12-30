import audioop
import subprocess
import sys
import tempfile
import wave
from pathlib import Path


dialog = [
    ("ru+m3", "Добрый день! Чем могу помочь?"),
    ("ru+f3", "Здравствуйте. Мне нужен хлеб и молоко, один литр."),
    ("ru+m3", "Вот свежий хлеб и молоко. Ещё есть сметана по акции, добавить?"),
    ("ru+f3", "Да, добавьте, пожалуйста. Можно оплатить картой?"),
    ("ru+m3", "Да, конечно. С вас триста двадцать рублей. Оплата прошла. Спасибо, до свидания!"),
    ("ru+f3", "Спасибо большое, до свидания."),
]

with tempfile.TemporaryDirectory(prefix="ai-qc-control-") as directory:
    part = Path(directory) / "speech.wav"
    with wave.open(sys.argv[1], "wb") as output:
        output.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        for voice, text in dialog:
            subprocess.run(["espeak-ng", "-v", voice, "-s", "135", "-w", str(part), text], check=True)
            with wave.open(str(part), "rb") as source:
                pcm = source.readframes(source.getnframes())
                pcm, _ = audioop.ratecv(pcm, 2, 1, source.getframerate(), 16000, None)
            output.writeframes(pcm + b"\0" * 6400)
