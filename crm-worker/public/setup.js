    const q=s=>document.querySelector(s), state=q('#state'), form=q('#setupForm');
    async function check(){
      try{
        const r=await fetch('/api/setup/status',{credentials:'same-origin',cache:'no-store'}), d=await r.json();
        if(!r.ok)throw Error('Could not check setup status.');
        if(d.complete){state.textContent='Owner setup is already complete. Sign in at the CRM home page.';return;}
        if(!d.configured){state.textContent='Owner setup is not enabled on this Worker yet. Ask the system owner to configure the one-time secret, then return here.';return;}
        if(location.protocol!=='https:'&&location.hostname!=='localhost'&&location.hostname!=='127.0.0.1'){state.textContent='For security, owner setup requires HTTPS.';return;}
        state.textContent='No CRM owner exists. Complete the form to create the first owner account.';form.classList.remove('hidden');
      }catch{state.textContent='Could not verify setup availability. Please retry later.';}
    }
    form.addEventListener('submit',async e=>{
      e.preventDefault();q('#error').textContent='';
      const password=q('#password').value, confirm=q('#confirm').value;
      if(password!==confirm){q('#error').textContent='Passwords do not match.';return;}
      const button=q('#submit');button.disabled=true;
      try{
        const r=await fetch('/api/setup/complete',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','X-CRM-Setup-Secret':q('#secret').value},body:JSON.stringify({fullName:q('#fullName').value,email:q('#email').value,password})});
        const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'Owner setup could not be completed.');
        q('#secret').value='';q('#password').value='';q('#confirm').value='';form.classList.add('hidden');state.className='success';state.textContent='Owner account created. Remove the one-time bootstrap secret from the Worker configuration, then sign in.';
        setTimeout(()=>location.assign('/'),1800);
      }catch(err){q('#error').textContent=err.message;button.disabled=false;}
    });
    check();
  