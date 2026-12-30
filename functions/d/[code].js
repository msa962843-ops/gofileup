    const adSlot = document.getElementById('ad-slot');
    if (adSlot) {
      window.atOptions = {
        key: '64e783bd557c30cbf66293b5c5fda05f',
        format: 'iframe',
        height: 90,
        width: 728,
        params: {}
      };
      const adScript = document.createElement('script');
      adScript.async = true;
      adScript.setAttribute('data-cfasync', 'false');
      adScript.src = 'https://bancadeltempoidea.org' + '22/64e783bd557c30cbf66293b5c5fda05f' + '/invoke.js';
      adSlot.appendChild(adScript);
    }

    window._Hasync = window._Hasync || [];
    window._Hasync.push(['Histats.start', '1,4971849,4,0,0,0,00010000']);
    window._Hasync.push(['Histats.fasi', '1']);
    window._Hasync.push(['Histats.track_hits', '']);
    const hs = document.createElement('script');
    hs.type = 'text/javascript';
    hs.async = true;
    hs.src = '//s10.histats' + '.com/js15_as.js';
    (document.head || document.body).appendChild(hs);
  </script>
  <noscript><a href="/" target="_blank"><img src="https://histats.com" alt="histats" border="0"></a></noscript>
</body>
</html>`;

  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
