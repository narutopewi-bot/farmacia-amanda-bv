import React, { useMemo, useState } from 'react';
import {
  UserCheck, Plus, Search, Key, Clock, Phone, X,
  Edit3, Trash2, KeyRound, Power, Eye, EyeOff,
  CheckCircle2, AlertTriangle, ShieldAlert
} from 'lucide-react';
import { Employee } from '../types';

interface EmployeesViewProps {
  employees: Employee[];
  currentUser?: Employee | null;
  onRefresh: () => void;
}

interface EmployeeFormState {
  name: string;
  id_number: string;
  phone: string;
  role: 'ADMIN' | 'CAJERO' | 'FARMACEUTICO' | 'BODEGUERO';
  shift: string;
  username: string;
  pin: string;
  active: boolean;
}

const EMPTY_FORM: EmployeeFormState = {
  name: '',
  id_number: '',
  phone: '',
  role: 'CAJERO',
  shift: 'Mañana',
  username: '',
  pin: '1234',
  active: true
};

export const EmployeesView: React.FC<EmployeesViewProps> = ({ employees, currentUser, onRefresh }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [revealedPins, setRevealedPins] = useState<Record<number, boolean>>({});

  // Create / Edit modal
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  const [formData, setFormData] = useState<EmployeeFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [isSavingForm, setIsSavingForm] = useState(false);

  // Quick Change PIN modal
  const [pinModalEmployee, setPinModalEmployee] = useState<Employee | null>(null);
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPinValue, setShowPinValue] = useState(false);
  const [pinError, setPinError] = useState('');
  const [isSavingPin, setIsSavingPin] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<Employee | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  // View toast
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4500);
  };

  const activeAdminCount = useMemo(
    () => employees.filter(e => e.role === 'ADMIN' && e.active === 1).length,
    [employees]
  );

  const filteredEmployees = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return employees.filter(emp => {
      if (roleFilter === 'INACTIVE' && emp.active === 1) return false;
      if (roleFilter !== 'ALL' && roleFilter !== 'INACTIVE' && emp.role !== roleFilter) return false;
      if (!q) return true;
      return (
        emp.name.toLowerCase().includes(q) ||
        emp.username.toLowerCase().includes(q) ||
        emp.id_number.toLowerCase().includes(q) ||
        (emp.phone || '').toLowerCase().includes(q)
      );
    });
  }, [employees, searchTerm, roleFilter]);

  const openCreateModal = () => {
    setEditingEmployee(null);
    setFormData(EMPTY_FORM);
    setFormError('');
    setShowFormModal(true);
  };

  const openEditModal = (emp: Employee) => {
    setEditingEmployee(emp);
    setFormData({
      name: emp.name || '',
      id_number: emp.id_number || '',
      phone: emp.phone || '',
      role: emp.role || 'CAJERO',
      shift: emp.shift || 'Mañana',
      username: emp.username || '',
      pin: '',
      active: emp.active !== 0
    });
    setFormError('');
    setShowFormModal(true);
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setIsSavingForm(true);
    try {
      const isEdit = Boolean(editingEmployee);
      const url = isEdit ? `/api/employees/${editingEmployee!.id}` : '/api/employees';
      const method = isEdit ? 'PUT' : 'POST';

      const payload: Record<string, any> = {
        name: formData.name.trim(),
        id_number: formData.id_number.trim(),
        phone: formData.phone.trim(),
        role: formData.role,
        shift: formData.shift,
        username: formData.username.trim().toLowerCase(),
        active: formData.active ? 1 : 0
      };
      if (!isEdit || formData.pin.trim() !== '') {
        payload.pin = formData.pin.trim();
      }

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo guardar el empleado');

      setShowFormModal(false);
      setEditingEmployee(null);
      setFormData(EMPTY_FORM);
      onRefresh();
      showToast(
        isEdit
          ? `✓ Empleado "${payload.name}" actualizado correctamente`
          : `✓ Empleado "${payload.name}" registrado con éxito`,
        'success'
      );
    } catch (err: any) {
      setFormError(err.message || 'Error guardando los datos');
    } finally {
      setIsSavingForm(false);
    }
  };

  const openChangePinModal = (emp: Employee) => {
    setPinModalEmployee(emp);
    setNewPin('');
    setConfirmPin('');
    setShowPinValue(false);
    setPinError('');
  };

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinModalEmployee) return;
    setPinError('');
    const trimmed = newPin.trim();
    if (trimmed.length < 4) {
      setPinError('La clave / PIN debe tener al menos 4 dígitos o caracteres.');
      return;
    }
    if (trimmed !== confirmPin.trim()) {
      setPinError('La confirmación no coincide con la nueva clave.');
      return;
    }

    setIsSavingPin(true);
    try {
      const res = await fetch(`/api/employees/${pinModalEmployee.id}/pin`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: trimmed })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo actualizar la clave');

      setPinModalEmployee(null);
      onRefresh();
      showToast(`✓ Clave de acceso de "${pinModalEmployee.name}" actualizada correctamente`, 'success');
    } catch (err: any) {
      setPinError(err.message || 'Error al actualizar la clave');
    } finally {
      setIsSavingPin(false);
    }
  };

  const handleToggleActive = async (emp: Employee) => {
    try {
      const res = await fetch(`/api/employees/${emp.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          active: emp.active ? 0 : 1,
          currentUserId: currentUser?.id
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo cambiar el estado');
      onRefresh();
      showToast(data.message || 'Estado actualizado', 'success');
    } catch (err: any) {
      showToast(err.message || 'Error cambiando el estado', 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteError('');
    setIsDeleting(true);
    try {
      const query = currentUser?.id ? `?currentUserId=${currentUser.id}` : '';
      const res = await fetch(`/api/employees/${deleteTarget.id}${query}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentUserId: currentUser?.id })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo eliminar el empleado');

      const deletedName = deleteTarget.name;
      setDeleteTarget(null);
      onRefresh();
      showToast(data.message || `✓ Empleado "${deletedName}" eliminado`, 'success');
    } catch (err: any) {
      setDeleteError(err.message || 'Error al eliminar');
    } finally {
      setIsDeleting(false);
    }
  };

  const getRoleBadge = (role: string) => {
    switch (role) {
      case 'ADMIN':
        return { label: 'Administrador ERP', bg: 'bg-purple-950/70 text-purple-300 border border-purple-800/80' };
      case 'FARMACEUTICO':
        return { label: 'Regente Farmacéutico', bg: 'bg-emerald-950/70 text-emerald-300 border border-emerald-800/80' };
      case 'CAJERO':
        return { label: 'Cajero Mostrador / POS', bg: 'bg-blue-950/70 text-blue-300 border border-blue-800/80' };
      case 'BODEGUERO':
        return { label: 'Bodeguero / Depósito', bg: 'bg-amber-950/70 text-amber-300 border border-amber-800/80' };
      default:
        return { label: role, bg: 'bg-slate-800 text-slate-300 border border-slate-700' };
    }
  };

  return (
    <div className="space-y-5">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl shadow-2xl border flex items-center gap-2.5 text-xs font-bold ${
            toast.type === 'success'
              ? 'bg-emerald-950/95 border-emerald-500/60 text-emerald-200'
              : 'bg-rose-950/95 border-rose-500/60 text-rose-200'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Header + Action */}
      <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 shadow-md flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
        <div>
          <h3 className="font-bold text-white text-sm flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-emerald-400" />
            <span>Equipo, Empleados y Turnos ({employees.length})</span>
          </h3>
          <p className="text-xs text-slate-400">
            Registra, edita, cambia claves/PIN, suspende o elimina personal sin perder historial de facturas
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="Buscar nombre, cédula o usuario..."
              className="w-full pl-8 pr-3 py-2 bg-[#0f172a] border border-slate-700 text-white placeholder-slate-500 rounded-xl text-xs focus:ring-2 focus:ring-emerald-500 outline-none"
            />
          </div>

          <select
            value={roleFilter}
            onChange={e => setRoleFilter(e.target.value)}
            className="bg-[#0f172a] border border-slate-700 text-slate-200 rounded-xl px-3 py-2 text-xs font-semibold focus:ring-2 focus:ring-emerald-500"
          >
            <option value="ALL">Todos ({employees.length})</option>
            <option value="ADMIN">Administradores</option>
            <option value="CAJERO">Cajeros</option>
            <option value="FARMACEUTICO">Farmacéuticos</option>
            <option value="BODEGUERO">Bodegueros</option>
            <option value="INACTIVE">Suspendidos</option>
          </select>

          <button
            onClick={openCreateModal}
            className="bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs py-2 px-4 rounded-xl flex items-center gap-1.5 shadow-md transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Registrar Empleado</span>
          </button>
        </div>
      </div>

      {/* Cards Grid */}
      {filteredEmployees.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-400">
          No hay empleados que coincidan con el filtro aplicado.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredEmployees.map(emp => {
            const badge = getRoleBadge(emp.role);
            const isCurrent = currentUser?.id === emp.id;
            const isOnlyActiveAdmin = emp.role === 'ADMIN' && emp.active === 1 && activeAdminCount <= 1;
            const isPinVisible = Boolean(revealedPins[emp.id]);
            const isActive = emp.active !== 0;

            return (
              <div
                key={emp.id}
                className={`bg-slate-900 p-4 rounded-2xl border shadow-md flex flex-col justify-between transition ${
                  isActive ? 'border-slate-800' : 'border-rose-900/50 opacity-80'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h4 className="font-bold text-white text-sm truncate">{emp.name}</h4>
                        {isCurrent && (
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-700">
                            Sesión actual
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-slate-400">C.I: {emp.id_number}</span>
                    </div>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${badge.bg}`}>
                      {badge.label}
                    </span>
                  </div>

                  <div className="space-y-1.5 text-xs text-slate-300 mt-3">
                    <div className="flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>Turno: <strong className="text-white">{emp.shift}</strong></span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>{emp.phone || 'Sin teléfono'}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Key className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">
                          Usuario: <strong className="font-mono text-white">{emp.username}</strong> &bull; PIN:{' '}
                          <strong className="font-mono text-emerald-300">
                            {isPinVisible ? (emp.pin || '****') : '****'}
                          </strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRevealedPins(prev => ({ ...prev, [emp.id]: !prev[emp.id] }))}
                        title={isPinVisible ? 'Ocultar PIN' : 'Ver PIN actual'}
                        className="p-1 text-slate-400 hover:text-white rounded-md hover:bg-slate-800 cursor-pointer shrink-0"
                      >
                        {isPinVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Status + Actions Footer */}
                <div className="mt-4 pt-3 border-t border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">
                      Estado:{' '}
                      <strong className={isActive ? 'text-emerald-400' : 'text-rose-400'}>
                        {isActive ? 'Activo' : 'Suspendido'}
                      </strong>
                    </span>
                    <span className="text-slate-500 font-mono">
                      {Number(emp.sales_count || 0)} facturas
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditModal(emp)}
                      title="Editar datos completos del empleado"
                      className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold border border-slate-700 transition cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-sky-400" />
                      <span>Editar</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openChangePinModal(emp)}
                      title="Cambiar clave o PIN de acceso"
                      className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold border border-slate-700 transition cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                      <span>Clave</span>
                    </button>

                    <button
                      type="button"
                      disabled={isCurrent || isOnlyActiveAdmin}
                      onClick={() => handleToggleActive(emp)}
                      title={
                        isCurrent
                          ? 'No puedes suspender tu propia sesión'
                          : isOnlyActiveAdmin
                            ? 'No puedes suspender al único Administrador activo'
                            : isActive
                              ? 'Suspender acceso temporalmente'
                              : 'Reactivar acceso'
                      }
                      className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-200 text-[11px] font-semibold border border-slate-700 transition cursor-pointer"
                    >
                      <Power className={`w-3.5 h-3.5 ${isActive ? 'text-orange-400' : 'text-emerald-400'}`} />
                      <span>{isActive ? 'Pausar' : 'Activar'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isCurrent || isOnlyActiveAdmin}
                      onClick={() => {
                        setDeleteError('');
                        setDeleteTarget(emp);
                      }}
                      title={
                        isCurrent
                          ? 'No puedes eliminar tu propio usuario activo'
                          : isOnlyActiveAdmin
                            ? 'Debe existir al menos un Administrador activo'
                            : 'Eliminar empleado definitivamente'
                      }
                      className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 disabled:opacity-40 disabled:cursor-not-allowed text-rose-300 text-[11px] font-semibold border border-rose-800/70 transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Eliminar</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal: Registrar o Editar Empleado */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-slate-900 text-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-slate-800">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="font-bold text-white text-sm">
                {editingEmployee ? `Editar a ${editingEmployee.name}` : 'Registrar Personal Farmacéutico'}
              </h3>
              <button onClick={() => setShowFormModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEmployee} className="space-y-3 mt-4 text-xs">
              {formError && (
                <div className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-700 text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label className="font-semibold text-slate-300 block mb-1">Nombre Completo *</label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={e => setFormData({ ...formData, name: e.target.value })}
                  placeholder="Ej: Alejandro Gómez"
                  className="w-full p-2 bg-[#0f172a] border border-slate-700 text-white placeholder-slate-500 rounded-lg focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-semibold text-slate-300 block mb-1">Cédula / Identificación *</label>
                  <input
                    type="text"
                    required
                    value={formData.id_number}
                    onChange={e => setFormData({ ...formData, id_number: e.target.value })}
                    placeholder="V-24890123"
                    className="w-full p-2 bg-[#0f172a] border border-slate-700 text-white placeholder-slate-500 rounded-lg focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-300 block mb-1">Teléfono</label>
                  <input
                    type="text"
                    value={formData.phone}
                    onChange={e => setFormData({ ...formData, phone: e.target.value })}
                    placeholder="0414-000-0000"
                    className="w-full p-2 bg-[#0f172a] border border-slate-700 text-white placeholder-slate-500 rounded-lg focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-semibold text-slate-300 block mb-1">Rol / Cargo *</label>
                  <select
                    value={formData.role}
                    onChange={e => setFormData({ ...formData, role: e.target.value as any })}
                    className="w-full p-2 bg-[#0f172a] border border-slate-700 text-white rounded-lg focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="CAJERO">Cajero / Mostrador</option>
                    <option value="FARMACEUTICO">Regente Farmacéutico</option>
                    <option value="ADMIN">Administrador</option>
                    <option value="BODEGUERO">Bodeguero / Depósito</option>
                  </select>
                </div>
                <div>
                  <label className="font-semibold text-slate-300 block mb-1">Turno de Trabajo</label>
                  <select
                    value={formData.shift}
                    onChange={e => setFormData({ ...formData, shift: e.target.value })}
                    className="w-full p-2 bg-[#0f172a] border border-slate-700 text-white rounded-lg focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="Mañana">Mañana (7am - 3pm)</option>
                    <option value="Tarde">Tarde (2pm - 10pm)</option>
                    <option value="Noche">Noche / Guardia</option>
                    <option value="Completo">Horario Completo</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 bg-[#0f172a] p-2.5 rounded-xl border border-slate-800">
                <div>
                  <label className="font-semibold text-slate-300 block mb-1">Usuario Sistema *</label>
                  <input
                    type="text"
                    required
                    value={formData.username}
                    onChange={e => setFormData({ ...formData, username: e.target.value })}
                    placeholder="agomez"
                    className="w-full p-1.5 bg-[#090d16] border border-slate-700 text-white rounded-lg font-mono text-xs focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-300 block mb-1">
                    {editingEmployee ? 'Nueva Clave / PIN (opcional)' : 'Clave / PIN (min. 4) *'}
                  </label>
                  <input
                    type="text"
                    required={!editingEmployee}
                    minLength={editingEmployee ? undefined : 4}
                    maxLength={20}
                    value={formData.pin}
                    onChange={e => setFormData({ ...formData, pin: e.target.value })}
                    placeholder={editingEmployee ? 'Dejar vacío = mantener' : '1234'}
                    className="w-full p-1.5 bg-[#090d16] border border-slate-700 text-white rounded-lg font-mono text-xs text-center focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {editingEmployee && (
                <label className="flex items-center justify-between p-2.5 rounded-xl bg-[#0f172a] border border-slate-800 cursor-pointer">
                  <span className="font-semibold text-slate-300">Usuario Activo (puede iniciar sesión)</span>
                  <input
                    type="checkbox"
                    checked={formData.active}
                    onChange={e => setFormData({ ...formData, active: e.target.checked })}
                    className="w-4 h-4 accent-emerald-500"
                  />
                </label>
              )}

              <div className="pt-3 border-t border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="px-4 py-2 border border-slate-700 rounded-xl text-slate-300 hover:bg-slate-800 font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingForm}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold rounded-xl shadow-md cursor-pointer"
                >
                  {isSavingForm ? 'Guardando...' : editingEmployee ? 'Actualizar Empleado' : 'Guardar Empleado'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Cambiar Clave / PIN */}
      {pinModalEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="bg-slate-900 text-white rounded-2xl shadow-2xl max-w-sm w-full p-6 border border-slate-800">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-amber-400" />
                <h3 className="font-bold text-white text-sm">Cambiar Clave / PIN</h3>
              </div>
              <button onClick={() => setPinModalEmployee(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSavePin} className="space-y-3 mt-4 text-xs">
              <p className="text-slate-300">
                Trabajador: <strong className="text-white">{pinModalEmployee.name}</strong>{' '}
                <span className="font-mono text-slate-400">(@{pinModalEmployee.username})</span>
              </p>

              {pinError && (
                <div className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-700 text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                  <span>{pinError}</span>
                </div>
              )}

              <div>
                <label className="font-semibold text-slate-300 block mb-1">Nueva Clave o PIN (mín. 4 caracteres) *</label>
                <div className="relative">
                  <input
                    type={showPinValue ? 'text' : 'password'}
                    required
                    minLength={4}
                    maxLength={20}
                    value={newPin}
                    onChange={e => setNewPin(e.target.value)}
                    placeholder="Ej: 4820"
                    className="w-full p-2 pr-9 bg-[#0f172a] border border-slate-700 text-white rounded-lg font-mono focus:ring-2 focus:ring-amber-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPinValue(v => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showPinValue ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="font-semibold text-slate-300 block mb-1">Confirmar Nueva Clave *</label>
                <input
                  type={showPinValue ? 'text' : 'password'}
                  required
                  minLength={4}
                  maxLength={20}
                  value={confirmPin}
                  onChange={e => setConfirmPin(e.target.value)}
                  placeholder="Repite la nueva clave"
                  className="w-full p-2 bg-[#0f172a] border border-slate-700 text-white rounded-lg font-mono focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="pt-3 border-t border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPinModalEmployee(null)}
                  className="px-4 py-2 border border-slate-700 rounded-xl text-slate-300 hover:bg-slate-800 font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingPin}
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold rounded-xl shadow-md cursor-pointer"
                >
                  {isSavingPin ? 'Guardando...' : 'Actualizar Clave'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Confirmar Eliminación de Empleado */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4">
          <div className="bg-slate-900 text-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-rose-800/70">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-rose-950/80 border border-rose-800 text-rose-400 shrink-0">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="font-bold text-white text-sm">¿Eliminar definitivamente a {deleteTarget.name}?</h3>
                <p className="text-xs text-slate-300">
                  Usuario <span className="font-mono text-white">@{deleteTarget.username}</span> ({deleteTarget.id_number}) perderá acceso de inmediato y desaparecerá del listado de personal.
                </p>
              </div>
            </div>

            {Number(deleteTarget.sales_count || 0) > 0 && (
              <div className="mt-4 p-3 rounded-xl bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200">
                Este trabajador tiene <strong>{deleteTarget.sales_count}</strong> facturas registradas. No te preocupes: su nombre seguirá visible en el historial contable y reportes de esas facturas pasadas.
              </div>
            )}

            {deleteError && (
              <div className="mt-3 p-2.5 rounded-xl bg-rose-950/80 border border-rose-700 text-rose-200 text-xs flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="mt-5 pt-3 border-t border-slate-800 flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 border border-slate-700 rounded-xl text-slate-300 hover:bg-slate-800 font-medium cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="px-5 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold rounded-xl shadow-md cursor-pointer"
              >
                {isDeleting ? 'Eliminando...' : 'Sí, Eliminar Empleado'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
