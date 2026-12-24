(() => {
  const intro = document.getElementById('sanchuan-intro');
  if (!intro) return;

  if (sessionStorage.getItem('sanchuanIntroPlayed')) {
    intro.remove();
    return;
  }

  sessionStorage.setItem('sanchuanIntroPlayed', '1');

  const content = intro.querySelector('.intro-content');
  const skipButton = intro.querySelector('.intro-skip');
  const viewport = window.visualViewport;

  /* 以整組動畫的基準尺寸計算唯一縮放比例 */
  const updateScale = () => {
    const width =
      (viewport && viewport.width) ||
      document.documentElement.clientWidth ||
      window.innerWidth;

    const height =
      (viewport && viewport.height) ||
      document.documentElement.clientHeight ||
      window.innerHeight;

    const availableWidth = Math.max(1, width - 32);
    const availableHeight = Math.max(1, height - 32);

    const scale = Math.max(
      0.1,
      Math.min(
        1,
        availableWidth / 520,
        availableHeight / 390
      )
    );

    if (content) {
      content.style.setProperty('--intro-scale', scale.toFixed(3));
    }
  };

  const removeScaleListeners = () => {
    window.removeEventListener('resize', updateScale);
    window.removeEventListener('orientationchange', updateScale);

    if (viewport) {
      viewport.removeEventListener('resize', updateScale);
    }
  };

  updateScale();

  window.addEventListener('resize', updateScale, { passive: true });
  window.addEventListener('orientationchange', updateScale, { passive: true });

  if (viewport) {
    viewport.addEventListener('resize', updateScale, { passive: true });
  }

  let hasFinished = false;
  const finish = () => {
    if (hasFinished) return;
    hasFinished = true;
    removeScaleListeners();
    intro.classList.add('intro-exit');
    setTimeout(() => intro.remove(), 850);
  };

  if (skipButton) skipButton.addEventListener('click', finish);

  const reducedMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)'
  ).matches;

  if (reducedMotion) {
    intro.classList.add('seal-stamped');
    setTimeout(finish, 1000);
    return;
  }

  const chars = ['三', '川', '當', '舖'];
  const containers = [...intro.querySelectorAll('.intro-char')];

  const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  async function writeCharacters() {
    if (typeof HanziWriter === 'undefined') {
      throw new Error('Hanzi Writer 載入失敗');
    }

    await wait(900);

    for (let i = 0; i < chars.length; i++) {
      const writer = HanziWriter.create(containers[i], chars[i], {
        width: 100,
        height: 100,
        padding: 5,
        showCharacter: false,
        showOutline: false,
        strokeColor: '#FB4202',
        radicalColor: '#FB4202',
        strokeAnimationSpeed: 6,
        delayBetweenStrokes: 0,
        delayBetweenLoops: 1000,
        drawingWidth: 8
      });

      await writer.animateCharacter();
    }

    await wait(250);
    intro.classList.add('seal-stamped');
    await wait(1300);
    finish();
  }

  writeCharacters().catch(error => {
    console.error('三川開場動畫錯誤：', error);
    finish();
  });

  setTimeout(() => {
    if (!intro.classList.contains('intro-exit')) {
      finish();
    }
  }, 35000);
})();
