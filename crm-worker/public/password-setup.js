    const q=s=>document.querySelector(s), state=q('#state'), form=q('#passwordForm');
    let token='';
    try{token=new URLSearchParams(location.hash.slice(1)).get('token')||'';}catch{}
    history.replaceState(null,'',location.pathname+location.search);
    if(token.length>=32&&token.length<=128&&location.protocol==='https:'){state.textContent='Your link is ready. Choose a password to activate your account.';form.classList.remove('hidden');}
    else{token='';state.textContent='This setup link is missing, invalid, or not being used over HTTPS. Ask the owner for a new link.';}
    form.addEventListener('submit',async e=>{
      e.preventDefault();q('#error').textContent='';
      const password=q('#password').value;
      if(password!==q('#confirm').value){q('#error').textContent='Passwords do not match.';return;}
      const button=q('#submit');button.disabled=true;
      try{
        const r=await fetch('/api/setup/password',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({token,password})});
        const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Password setup could not be completed.');
        token='';q('#password').value='';q('#confirm').value='';form.classList.add('hidden');state.className='success';state.textContent='Password set. Your account is active; sign in at the CRM home page.';
        setTimeout(()=>location.assign('/'),1800);
      }catch(err){q('#error').textContent=err.message;button.disabled=false;}
    });
  