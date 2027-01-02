#!/usr/bin/env python3
"""Procedural page-flip sound effects for the booklist 3D flow shelf.

Regenerates the two audio assets played by app/src/services/booklistSfx.ts:

    app/public/assets/book-page-flip-slow.mp3   (0.64 s, slow cover flip)
    app/public/assets/book-page-flip-fast.mp3   (1.95 s, page riffle)

from code alone -- no recorded samples are embedded, and the emitted files
carry no metadata (no ID3v1/ID3v2, no XMP, no Xing/Info or LAME tag frame).

How it works
------------
Both clips are synthesized with a 14-band noise vocoder driven by a "spectral
envelope score":

  * 14 log-spaced frequency bands cover 20 Hz - 16 kHz.  For each clip the
    score stores the band RMS level (dBFS) of every 5 ms frame -- the
    time-frequency energy contour of a page turn / page riffle.
  * synthesize() draws fresh Gaussian noise per band, FFT band-passes it,
    scales each band by its interpolated time-varying envelope and sums the
    bands.  The result is band-limited with an FFT low-pass (15.8 kHz slow,
    11.6 kHz fast) and normalised to the reference RMS loudness.
  * Each clip's RNG seed was picked so the random noise realisation also
    reproduces the reference peak level.

No sample values or phases of the reference waveform are reused -- only its
time-frequency energy contours (like a written-down sound score).  The score
tables live in CLIPS below as zlib-compressed int8 dBFS grids (band-major,
one row per band, one column per 5 ms frame), base85-encoded; run with
--dump-score to print them in human-readable form.

Usage
-----
    python generate-booklist-sfx.py                  # write both MP3s
    python generate-booklist-sfx.py --out-dir DIR    # write somewhere else
    python generate-booklist-sfx.py --wav-only       # WAV instead of MP3
    python generate-booklist-sfx.py --keep-wav       # keep source WAV too
    python generate-booklist-sfx.py --dump-score     # print the score grids

Requirements: Python 3.9+ and numpy.  MP3 encoding needs `ffmpeg` with
libmp3lame on PATH (or pass --ffmpeg PATH); --wav-only skips it.
"""

from __future__ import annotations

import argparse
import base64
import re
import shutil
import subprocess
import sys
import tempfile
import wave
import zlib
from pathlib import Path

import numpy as np

SAMPLE_RATE = 48000
HOP_SECONDS = 0.005
FRAME_SAMPLES = int(round(SAMPLE_RATE * HOP_SECONDS))
MP3_BITRATE = "128k"
CHANNELS = 2

# (low_hz, high_hz) -- log-spaced analysis/synthesis bands, 20 Hz .. 16 kHz.
BANDS = [
    (20, 60),
    (60, 120),
    (120, 250),
    (250, 500),
    (500, 800),
    (800, 1200),
    (1200, 1800),
    (1800, 2500),
    (2500, 3500),
    (3500, 5000),
    (5000, 7500),
    (7500, 10000),
    (10000, 13000),
    (13000, 16000),
]

# Score encoding: int8 dBFS per (band, frame), band-major, zlib + base85.
CLIPS: dict[str, dict[str, object]] = {
    "book-page-flip-slow": {
        "frames": 128,          # 128 * 5 ms = 0.640 s
        "seed": 5,
        "lowpass_hz": 15800,
        "rms": 0.06817801506899092,
        "score_b85": """
c-l=>iFVsI7XAN^aN9VEW7+X0%hWDWq__gy00JNuf{WxjP22f~dG5?4gQMl(2;zNrc@NX+!+N{j>?4dQrUeQES_#2r)s&?0aUP{P
POCI0lv75fP<3r&-|*a=+Vf}(=e<#l9PRIK-MOm@(>JwlnN)f_b!S~8*>c{nB1i})gyn9EkM3%_-Y;g4Gsl^I`1tYeVL5f9a3AGG
vi1EC5HVmCKFU*Xf7k>#$MJ4~O4`V_@3bb$S|b~+MO{-S-dEfA!(ejCIAfw|d&{)ZieSPjFUQDFGn5rYj-$O791q*slk@U)_hEAL
+Xbvo*DvcZtCBGA4tar4$x4hPgd*2n2chfcc^vw?IN4z$WhntnlSb4yPiaj^j8IzDwrvEhWkXSx;aqT9aZ>S$qO=Hu!+aMeA@*Z$
?W`6nce_|VPN$D|pFaO`@z1*1MMae!q6lSCg|nh8ODtrTBJ3f&X9TCm7=Gl#Kp80nDBK8%Ns^UC5W=BUX<8M;@GOpl!_vdi5ky0T
a8A+;`{BWhae#uO=O1EkznVEu_xHDVw^zUZ2mj;N&*Fpcdr@4b6|GqnB$9#iC`<Aq3X&M5evGnOsxmHG(>6xaA}_Nn^@8}|riFwM
P%b$~sk?VKhn??6aa9pfS6LFSc5xOKIm*J+-);Bnwexg)^X2;Ef9YRb_?YG-_maF21!0=zWo~VmCrN@r58Noy5QhOWMrmDJ+jp-+
*Qi>ED#bWVB4J)f3%1*u7By7h1+0qew{OER3RaOQ%}TA5<%-rAd%NxO>EZVN^X32GF9N8Pagd7|IMOO1#p$FPt{TlnElE+cnl+H=
UWsNr4`&E}tEsLDt$=05PT#)04sWl+sAO9pKRQ+<DNlc$$JbY*rKrlL(`Fo%Zb%u$!D=<1K1@FSz>g?v1jJhR=YHr-r=>ohRcllY
T1yBxYos*x?e{;7vi-@vTH9GpB_~By5=8j-KLPyjKTg&tLsFEuX&I7#y$z?~+%Zb?nnA~aVzj`q>+RO_>HY2J-+thGq^`MA9Gc32
y=`Y@H_BG(7T(ZFT1v@;u~3_~?O;aRDXT#x3M~LJ=YM{Cd$ZsF8kJET43E8Ibf~_6hkqDN@(iUpt?QEJ;NpJ2be<k3w_h%Q{efRF
ps5=P6(}Voh^X5hJ{tqHbz^mFjA>P8THCd41NFd8LshIKgi^tVe(d$>49;<y2S?xCt~U7G!IMOuquBS3sK6)<j{EiMW%_V4x%zbZ
lm102q%n{y+rA5+J7bOQ45S=zK@8K`4x)4#$MbnO!6}$F0~pn{l7SAedMh+c!KP_MlOB(ryIF0bR|E2(Bng7;&iDOb=dM?CX#M-U
>&f+(tDp2QVk!XZJ-}_(^;!dAAg3E}A5s8bcl~KRpMd2E8SJd?hH-c|gV&~qu23+SYrtk4DhLC2yPiAq9gLL2akE}HFV5Ostd<LB
<~+|H?!QhZ*TDb7FF*Z<Nh#ndpfa?WGPZ>g+k*43?|R!0BfQ?%=`@_i0X*otz61K;k%jX{)|@pk;p>`}M}S|xILnQ9*l$+LmzU?~
*>Vl=tHu0zHhs9iyO~U`F8|N|i+zB>MlM7HmyZx|eZV|{dLRuT3%G7UmLB2<-$UQ`aNxZ<1;?R81$Rsd4GO(TDpDS{3!pi3763kX
o}V5bpQg^jS<GLY_ubd8H`iC6FF*W4|KFKemC^
""",
    },
    "book-page-flip-fast": {
        "frames": 390,          # 390 * 5 ms = 1.950 s
        "seed": 11,
        "lowpass_hz": 11600,
        "rms": 0.04782486129213367,
        "score_b85": """
c-nPWXLjq%a@_wSC^3r46eCE02|0&BoIxf<N%ymTe7pn~bl>wogAynq%yd^*S9kXYz20#6Jb4*C^e2zA_xa*w@%sAq`o3JRh4q2k
bBC?KZ9bMC+y^(`EOv{{>+|A$v7Rm8-#2T4+i$k-uZ!jC?dfIOn=iQyzu9xbcDLOwma~`lx5>xbX1(H90?+fC_1p7u!S8k(jz8>A
>)mF)#_7QETkg0!35V11$n!fq%B>IE^ZvN!vA(ceZI%L-SaOS9cW?*cblRUc{OoP{zW$ic-eym4!`|J?<Kycqx7>5b?P+@u_NT*X
zvuQ_n21ew`|WnMUOauQW^25(Uc!#udbNR5^X2<yzFlyO6}R4Q7TeACz#UfG+3a~XTdroC1-Io6n<KYhuU{vRZ~RU^8ImDsCvmgf
3i};DUyNVh-{)^{?=SE3m&N9N^8t(i;d;GVtv(jd^OyPCYPOm!=0I}!F`G?a#!nBg)7Qz<Xx!^fMuXn;`Gwn`Bvscn`FK_|O*c$k
Ic`No+Nrkd`h<9fBI}Oln&R2?Nf=m$>j!~r8kXxjI!ThywN%ltY&?t0@=3K^4~L^FSitpM$1+XZGECR^J<rF<actADZBvzG({WtS
55gpgNf3D5qo!?Jx^6k$E<xa^XAM@VCt0^FLp<o%CL~x0D`P3wHZ|qQ%XmgUY1q%PG}-h+SS{@KlB%k@X?FHFzmGe%?Z75jV|3dX
hGpr}>L?;;vLZ{etQbxZM#QrWRX(3}%Tz>770#VGjtP`>%dld~vJg8vuB{o42eWM*+h9G@Fmw$Y>WYR(4g7&`We@9AMLeI6!dX^T
MLM4jJK=abY!|cFr~6*-;ho#7ZeZ$g3U~y*B}O!~d^e8$I7`!#CX8l`=7H`<ag;@AlILks(JYTulCh}xzEv3sBU+YeOv5OQlZ3K3
uW6h#m$oUgG^9lshXqZuC`wW{smrR))7bMfES1tQiP9`<uPLJuVU%Vi3s_FWn9-^XQWnM}34GulCTZQ4F)gScQ(CYjpbWutV%Wq|
KlMVIMPZgFMNxlVo02jbvZ^j=#G*9t-K?&$I&6-!gvC)3h8=HksmQakp+#pCOzC_{T+0oD(2Hr7#!<lv)|P&hBt=GOQM21mQ?jz9
c^$|2HzH}QlQazUC`7PAk_AB=r6Fuja!MGBlK|{Z;Xp^LgxL03*Kj)SxYekKW4zOB&kMuY3c@rA;A#@ZIMK3Zby-w(Q<bdBQ|1=1
lh#F4lx0x@$uzI=T{m@esVFOwjAeP1Gq0?&0#|8!Et|5bE|<&gR%S(3(6XrOg4XS|zJ4~%wXMoLh)5Bq8Eb0bP$fAj89dG6D9;&9
%C>3hTNCBjlIDz+bwit?=^n1CB4L*{D}WM<eXNrrq9q8!il)dvf3D@FOjvcvi@a{~B+b&YVX(ZaXo_&c7n-CgOQR&ODp+#4#6_Oq
62&JDQ*bX2(xAzUthzN=G|!8w%A1rGd0ThZA^K4orA3916nXAP1muWQ&x1*E5E4W_j$F$Rz&<ZAd}KVh5Jv<FkBl|MldxJYrd<?z
3msWtyS`~zgg9p_4Lm<i9Y0HHk(F7~IZna$EDz(H<t#yH8Jth*G)BzZuiGuD+6!0{(lkh_w5+0x)tL|HKHJ-+t*&364Nd%vrsT7!
qNHiRzp-ZCvOJH1IP^k?)NRwk$*RcXm}E%8_|meJ{d4(ho16uCdua<6!=$nzfT=7Hi6p9u7`_v*CUqD~kcZHc`dWRn_Ikb6ZJJ)%
{8AKoReoN|3gOGkw#Es$h5#UUXdDtCnwDt^OLH&?OhW#IlmuB32VeqYmum$}>$Wa`ZdsgV#q}#KSxSS@NwOfKc~L+!svxB_^pJR=
=R>za4B`cz>&FR2o_GWT=J=5pW}c~Pj_>Nn1HWF3f1@xL4O6on$9Js2w=EkIifFh|nSnkqGlfDFKmZW{>`lQgb-{8V`-LYWLT_K+
`SsR9dmsy8QM7mfv@MeAPy6}#dHrhs^Ut5}nn6@p04xAW)m*P%w}1Y$WoVNqg31T<&-KcRFR&d_Mxl90S+KNfK=)hSq(yzX<}8d@
=@!V$q|=!M$=EU^Ie}Eh)FVh}q%j1Bvi!5`<nXioxnRpQ%bV&}Fl09ctFSOsE+%dWsS88TE0N_nM6#nlOCkpPM<L3H8~J|Gv@P@?
DdEYj`D%(TSH3TK3iyfT#(t6}Zd~S|EZBf^7J04`SiW!Bp6i*W??hQ)`_Nz1s&3VQpav_3=@<uY@%lFvdJkt!?MkBN7=hzBUK$}F
wizT@n$swOWo1QUmShzagcVi!-IlcaukYK>cbP>A`|qEh>+PT0*H@hoR1IiSQ5JDkvFhjR>*wqG-G2VZXOnl#!HO))ApGBW{qoPX
hO|R%vzYkJcX_FiBcHfd<`4|8#22m0OY>FH>UwJ+N&#WuDwu$xkY|)Z46@iK9<c+2B7*q3IA?WQ)9dwi0Y5(R4LPDEtG_a2cAn%-
i719Kd<9*J4>=|*3o@Fc;DY%nYE)T(&S)jj9r&cK+v0l3KnCRXtwo;F{O6L#VTdXkIhNyNH5fw!Sbez^U_HPF>>f(Drl800GE}cP
M5VQep%c8O$g*Xb>S6Qt_VBMLh=zQURZX-^EA$cnNVOc>!43iR+H>JT8K=0D=M{L6r`K!2*q`rDR09&Z?f?AT>b7$jS_5T7%?m?<
)+(Z(m(QlYf_^t}3p(i$C~uskBx!Hg=5{T+%4)|kqTm!aWPN@4`YKVMq2x$H76ydIWm+UrlwWGbh~*Wi|4yC|q(u~aVNv@|*Yb2N
84UNVE*vz6dVbxIRTuEMsoDgMMuhZ)?NJz97>!-iLiZEcj$t_H)qqdn#VPS3=$k{_ya>?n0R-E_P0*%A+#ys9)g+4ah}5MADx>QP
0(=KLHihpY$eJd;YuQ~498)*YuIcJoCAjAXaU2=;Ns=^I-}4(ulz4PV)5+f`OwQWraF%q@QXJp29b#$*k^@~RI?K?}4fG0bVw+Zw
5Z6Vsb4A%Fp9n?Pm7eNPP16XqF3)^q6qw<go~fI@OHe`4HpKyI7L4$mpleB7k~vODsh`GRBKkjqT5Oy2r-(^fpynkBx|G64o9gR+
;AU><qwNR-x9fV*URWgS=;V5i?obL!nH`WQc%E;YotlD-L3S;$X+q+zH*wG;dp?CA6SS8VIut`O(No%n?I@P%+Og}#kP7(hn6}|M
MFw~AF)c&aZI?g^{G6eI!eZ#JEvrf_bhwsdpgo1Opm_%9@WtvHZS>Q&YbBPhX=gOQ3K*^eQtYTA2QU@sBEQDa#I5J=PlMs#DBSH%
$CHRoSrSz=$%bdhs;sD*Wonk;>#Bir4o4*g%+U<l_84-}ts3Y#dT^Jvj07m|ommPz3qs4X4LqrX$Q^*L7kX%b(M_Wh!`V-MCj=`A
9JlM)QG#Mqi|QEJA9V;q2uKkcHg?s(NVL!hNMK>eFuLKw_M_C+F>auHr@7sA=(>e|T?M$f2oNz8kV_J|wxI$EtApFJ+|+}?phu!9
@K071U<0-yh&Dn_u#Sca2)~Y7q$Va5+}D25gUOIO4|oG$OH~ac^)SFF-DqWk_@-u>%I{8^YUnCffkqM=@1Ml8jL-QjVHP`x2h5xM
6My7)``vcASj=9YCij1%&_770(^(YHilk%quw6}(M5WtHv$N1ZH3xGXU4h|}q9~>fxp4^vU4AFAF!9iI=>|;FU=oR|6j4y{y6M74
+qb+38KN7YPJnWTCK&t$iI85M@VNm=X%{_+O6Vt^8$c3b8UPgowavA=`Oig`JBY50@hgZJHGz>P8CC>k&<xlJV=Yt$6>!^@k6t6P
Z5uFI01KdapiE3iWWg`Q264cFF%waPZ9y2POxHUFLBJs&Z3z^VZtOyQJ%XHto_4QwBO5?cn4@42Ge{66ooA}9$|A5)ySSmWMiB`@
Q_&>lc$UTE=?s96=i}jU<PZGeu-_mJ7OTbl^=Ufl{p&bL!v265osWv7oMlDCBzcx)6H!fF2|KH@ZmOav%4bnJ>$a)`Swc|Hu_;;r
kV@{Tr71Q_Rgid?V&$_0UMMo0)GfE09~DWJAtFHYmp7&YUSfm|Y-n+yVDhxk-r0U9J3uk^Fm!5uH^+m3h{o?sk4e-=E>LFahAK&V
mv}0OE#ZAtM`|fu4&z1B{bi*jt00%Anr;AKEDxLlIgtpWB7vilq*!1+$}nIC#Y98HPVj+6y58Ld)Fz^Ux*E7HoRX1SN;hK1x+*G$
>iHyaRZSMb`ZN4fbs2%Q{Se7ZOa&DI^YTeNAO}vT!*MV0yucp>ezTs<UuW;{kI$pQzoWnj^VNL4<W?(A5H`H9U9HwzB#pG+8zTNV
3A@8_!)-R})n>an$-+T8V%9$%_s9L7Kc5AG|NRm86GC-XWq!|ZH^P=XZx2V|BpgH@jqz?LY*pg`Yen40)B54qnJ5{OstCgVBxxNy
h_x)9L|fitJ(=hE{Z81y7=b@_L^-I+*>s2mX5nASwa$Co+F^0HC-K~Fe~=D){&>Pwyvc7l4oe8g3P}_-^DOMR9WVSE!*M%K5Kmo1
H1I{hH6YmmCdc-P=eFDy;tewErm3D3*w}%x+ikIgD<1Y(NQC4|ys+B}2jH{AdK|w;*%i;yS=w*6>&<$-TrStk6}Mci=JWZ-eDN`R
eR+C%oc4#q!QEZ&|Bn9O0?}O=_Hp`Es(x?qIPAYo@9*!Y{k!3)_wP5RkN6!tPDbN#|Nee(H$jo_j|O*x{@vaEXfPa4hWCTN%RSxW
?@@pF(0}aK9Q3El;q-C(G932%{o%`KG@eWzrjL(LZ{tCK{Pa8>O(uB%ZaNyjje7n2yT^Y2?$?_8!2mW4hEIdnr^m%=`#c#B$NkB4
y&ex>1Rfpqd&8&EeQz{*dVm2izuOU3+~4;GgBJ+!!}w`D>ECth-u-n3uRM&#qo?uP>~V}c!@=vrWI7r5_{HS@zW@8kcszaoc%F<V
Z@{3B54`LRmd|5IN&n&Tc{+uG_x<1X{sMRR@X#NQ#={P=`+sA6-~0cM{{_gwxu*
""",
    },
}

# libmp3lame sprinkles its version string ("LAME3.100") and bare "LAME"
# markers followed by 0xAA/0x55 fill into ancillary frame padding; decoders
# skip those bytes (zeroing them leaves decoded PCM bit-identical), but it
# is still an encoder watermark we strip below.
_LAME_STRING_RE = re.compile(rb"LAME\d+\.\d+|LAME(?=\xaa|\x55)")


def decode_score(blob: str, n_bands: int, n_frames: int) -> np.ndarray:
    raw = zlib.decompress(base64.b85decode("".join(blob.split())))
    score = np.frombuffer(raw, dtype=np.int8).reshape(n_bands, n_frames)
    return score.astype(np.float64)


def band_noise(n: int, lo: float, hi: float, rng: np.random.Generator) -> np.ndarray:
    """Unit-RMS Gaussian noise band-passed between lo..hi Hz (soft FFT edges)."""
    spec = np.fft.rfft(rng.standard_normal(n))
    freqs = np.fft.rfftfreq(n, 1.0 / SAMPLE_RATE)
    gain = np.ones_like(freqs)
    if lo > 0:
        width = lo * 0.25
        rise = np.clip((freqs - (lo - width)) / (2.0 * width), 0.0, 1.0)
        gain *= 0.5 - 0.5 * np.cos(np.pi * rise)
    if hi < SAMPLE_RATE / 2:
        width = hi * 0.15
        fall = np.clip(((hi + width) - freqs) / (2.0 * width), 0.0, 1.0)
        gain *= 0.5 - 0.5 * np.cos(np.pi * fall)
    band = np.fft.irfft(spec * gain, n)
    return band / np.sqrt(np.mean(band * band))


def synthesize(score_db: np.ndarray, seed: int, lowpass_hz: float, rms: float) -> np.ndarray:
    """Render a score grid to mono float audio in [-1, 1]."""
    n = int(score_db.shape[1]) * FRAME_SAMPLES
    rng = np.random.default_rng(seed)
    timeline = np.arange(n) / SAMPLE_RATE
    centers = (np.arange(score_db.shape[1]) + 0.5) * HOP_SECONDS
    out = np.zeros(n)
    for row, (lo, hi) in zip(score_db, BANDS):
        env = 10.0 ** (row / 20.0)  # dBFS -> linear RMS amplitude
        envelope = np.interp(timeline, centers, env, left=0.0, right=0.0)
        out += band_noise(n, lo, hi, rng) * envelope

    # Re-apply the source band limit (also removes filter-edge leakage).
    spec = np.fft.rfft(out)
    freqs = np.fft.rfftfreq(n, 1.0 / SAMPLE_RATE)
    width = lowpass_hz * 0.02
    gain = np.clip((lowpass_hz + width - freqs) / (2.0 * width), 0.0, 1.0)
    gain = 0.5 - 0.5 * np.cos(np.pi * gain)
    out = np.fft.irfft(spec * gain, n)

    return out * (rms / np.sqrt(np.mean(out * out)))


def write_wav(path: Path, mono: np.ndarray) -> None:
    """Write 16-bit stereo WAV with identical L/R channels (dual mono)."""
    pcm = np.round(np.clip(mono, -1.0, 1.0) * 32767.0).astype("<i2")
    stereo = np.repeat(pcm[:, np.newaxis], CHANNELS, axis=1)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(stereo.tobytes())


def strip_encoder_watermark(mp3_path: Path) -> None:
    """Zero libmp3lame's encoder string found in ancillary frame padding."""
    data = bytearray(mp3_path.read_bytes())
    for match in list(_LAME_STRING_RE.finditer(data)):
        data[match.start():match.end()] = b"\x00" * (match.end() - match.start())
    mp3_path.write_bytes(bytes(data))


def encode_mp3(ffmpeg: str, wav_path: Path, mp3_path: Path) -> None:
    """Encode WAV to CBR MP3 with an empty container (no tags, no Info frame)."""
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-i",
            str(wav_path),
            "-c:a",
            "libmp3lame",
            "-b:a",
            MP3_BITRATE,
            "-ar",
            str(SAMPLE_RATE),
            "-ac",
            str(CHANNELS),
            "-map_metadata",
            "-1",
            "-id3v2_version",
            "0",
            "-write_id3v1",
            "0",
            "-write_xing",
            "0",
            str(mp3_path),
        ],
        check=True,
    )
    strip_encoder_watermark(mp3_path)


def verify_no_metadata(mp3_path: Path) -> None:
    """Fail loudly if the encoded file still carries any tag/watermark."""
    data = mp3_path.read_bytes()
    problems = []
    if data[:3] == b"ID3" or data[-128:-125] == b"TAG":
        problems.append("ID3 tag")
    sync = data[:2]
    if sync not in (b"\xff\xfb", b"\xff\xfa", b"\xff\xf3", b"\xff\xf2"):
        problems.append("not a bare MPEG audio stream")
    if b"Xing" in data or b"Info" in data[:512]:
        problems.append("Xing/Info header")
    if _LAME_STRING_RE.search(data):
        problems.append("LAME encoder string")
    if b"xmpmeta" in data or b"xpacket" in data:
        problems.append("XMP packet")
    if problems:
        raise RuntimeError(f"{mp3_path.name}: metadata check failed: {', '.join(problems)}")


def dump_score(name: str, spec: dict[str, object], score: np.ndarray) -> None:
    print(f"# {name}: {score.shape[1]} frames x {HOP_SECONDS * 1000:.0f} ms "
          f"= {score.shape[1] * HOP_SECONDS:.3f} s, {len(BANDS)} bands, "
          f"seed={spec['seed']}, rms={spec['rms']:.6f}")
    header = "    t_ms " + " ".join(f"{i:4d}" for i in range(score.shape[1]))
    print(header)
    for (lo, hi), row in zip(BANDS, score):
        cells = " ".join(f"{int(round(v)):4d}" for v in row)
        print(f"{lo:5d}-{hi:5d} {cells}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Synthesize the booklist page-flip sound effects.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    default_out = Path(__file__).resolve().parent.parent / "public" / "assets"
    parser.add_argument("--out-dir", type=Path, default=default_out,
                        help=f"output directory (default: {default_out})")
    parser.add_argument("--ffmpeg", default="ffmpeg",
                        help="ffmpeg executable to use for MP3 encoding")
    parser.add_argument("--wav-only", action="store_true",
                        help="write WAV files instead of MP3 (no ffmpeg needed)")
    parser.add_argument("--keep-wav", action="store_true",
                        help="also keep the intermediate WAV next to the MP3")
    parser.add_argument("--dump-score", action="store_true",
                        help="print the decoded dBFS score grids and exit")
    args = parser.parse_args(argv)

    rendered: list[tuple[str, np.ndarray]] = []
    for name, spec in CLIPS.items():
        score = decode_score(str(spec["score_b85"]), len(BANDS), int(spec["frames"]))
        if args.dump_score:
            dump_score(name, spec, score)
            continue
        audio = synthesize(score, int(spec["seed"]), float(spec["lowpass_hz"]), float(spec["rms"]))
        rendered.append((name, audio))
    if args.dump_score:
        return 0

    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    ffmpeg = None
    if not args.wav_only:
        ffmpeg = shutil.which(args.ffmpeg) or (args.ffmpeg if Path(args.ffmpeg).is_file() else None)
        if ffmpeg is None:
            print(f"error: ffmpeg not found ({args.ffmpeg!r}); install ffmpeg or use --wav-only",
                  file=sys.stderr)
            return 1

    with tempfile.TemporaryDirectory(prefix="booklist-sfx-") as tmp:
        for name, audio in rendered:
            if args.wav_only:
                wav_path = out_dir / f"{name}.wav"
                write_wav(wav_path, audio)
                print(f"wrote {wav_path}")
                continue
            tmp_wav = Path(tmp) / f"{name}.wav"
            write_wav(tmp_wav, audio)
            mp3_path = out_dir / f"{name}.mp3"
            encode_mp3(str(ffmpeg), tmp_wav, mp3_path)
            verify_no_metadata(mp3_path)
            if args.keep_wav:
                keep = out_dir / f"{name}.wav"
                shutil.copyfile(tmp_wav, keep)
                print(f"wrote {keep}")
            print(f"wrote {mp3_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
