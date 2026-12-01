import Swal from 'sweetalert2';

export const toast = (title: string, icon: 'success' | 'error' | 'info' | 'warning' = 'success') => {
  return Swal.fire({
    toast: true,
    position: 'top-end',
    showConfirmButton: false,
    timer: 3000,
    timerProgressBar: true,
    icon,
    title,
    background: '#ffffff',
    color: '#334155',
    customClass: {
      popup: 'rounded-xl shadow-lg border border-gray-100'
    }
  });
};

toast.success = (title: string) => toast(title, 'success');
toast.error = (title: string) => toast(title, 'error');
toast.info = (title: string) => toast(title, 'info');
toast.warning = (title: string) => toast(title, 'warning');

export const confirmAlert = (title: string, text?: string, confirmButtonText: string = 'Ya, Lanjutkan') => {
  return Swal.fire({
    title,
    text,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#7C3AED',
    cancelButtonColor: '#94a3b8',
    confirmButtonText,
    cancelButtonText: 'Batal',
    customClass: {
      popup: 'rounded-2xl',
      confirmButton: 'rounded-lg font-semibold px-5',
      cancelButton: 'rounded-lg font-semibold px-5'
    }
  });
};

export const errorAlert = (title: string, text?: string) => {
  return Swal.fire({
    title,
    text,
    icon: 'error',
    confirmButtonColor: '#7C3AED',
    confirmButtonText: 'OK',
    customClass: {
      popup: 'rounded-2xl',
      confirmButton: 'rounded-lg font-semibold px-5'
    }
  });
};
